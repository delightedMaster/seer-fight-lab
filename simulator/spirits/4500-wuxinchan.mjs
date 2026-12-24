/**
 * #4500 武心婵 (effectIcon:1724) — Single-file autonomous spirit plugin.
 *
 * - 魂印（PVP，boss 无效，`effectIcon:1724` / `effectDes:212-215` 红黄蓝白四色龙鳞）：
 *   1. S1 后台全局保护：自身位于出战背包且未消逝时（死亡仍生效，被消逝后无效），
 *      双方场下精灵的体力与 PP 值均不会减少（`RULE_CHANNELS.BENCH_PROTECT_TEAM`）。
 *   2. S2 龙系本系加成：自身的龙系技能获得 1.5× 本系加成（`passive:dragonStab`）。
 *   3. S3 首次出战登场：获得红、黄、蓝三色龙鳞（下场保留），初始封印第五技能「婵·命定星缘」。
 *   4. S4/S5/S6 三色龙鳞（免疫后当回合不立即脱落，延迟至 `unbeatenEnd` 脱鳞并反消对手，阵亡不触发）：
 *      - 红色龙鳞：免疫攻击伤害（Phase 9 `IMMUNE_ATTACK_DAMAGE`，可穿盔）、固定/百分比伤害（`IMMUNE_PINK`，不免真伤/属伤/额外行动）→ `unbeatenEnd` 脱鳞并消除对手回合类效果；
 *      - 黄色龙鳞：免疫异常状态（`BLOCKS_STATUS`）→ `unbeatenEnd` 脱鳞并消除对手能力提升（经 `clearFoeStatUps`）；
 *      - 蓝色龙鳞：免疫能力下降（`BLOCKS_STAT_DOWN`）→ `unbeatenEnd` 脱鳞并消除对手护盾与护罩。
 *   5. S7 白色龙鳞与解封第五：首次三色龙鳞全失时（限 1 次，位于 `unbeatenEnd`）获 3 回合白色龙鳞（下场不保留）并永久解封第五技能；
 *      - 持有期间全免疫攻/固/粉伤、异常与能力下降；
 *      - `battlePhaseEnd` 按当回合成功免疫项逐条反制（下攻 +100% / 300 固 / 30% 自身最大体力粉 / 随机 2 控经 `putStatus` / 全属性 -2）；
 *      - `turnEnd` 扣减回合数，到期归零、主动切下场或被第五主动解放时均触发四项全消（回合类 + `clearFoeStatUps` + 护盾护罩）。
 * - 专属核心技能 SideEffects（11 项；共享 SE `733` 与通用 `1989` 不在此重复注册）：
 *   - 1984 (瓏啸·绛/瓏灵·绯): {0} 回合内受到攻击伤害额外减少 {1}%（乘算 `INCOMING_ATTACK_EXTRA_MUL`，非加算槽）
 *   - 1985 (瓏啸·绛/瓏灵·绯): 攻击伤害通用加算提升 {0}%，持红/白鳞翻倍
 *   - 1986 (瓏啸·绛/瓏灵·绯): 技效时点附加 {0} 点固定伤害，持红/白鳞翻倍
 *   - 1987 (瓏啸·绛/瓏灵·绯): 技效时点附加自身最大体力 {0}% 百分比伤害，持红/白鳞翻倍
 *   - 1988 (瓏灵·缃/瓏啸·缊): 技效时点随机附加 {0} 种异常，持黄/白鳞改为控制类异常
 *   - 1990 (瓏灵·缥/瓏啸·绀): 技效时点对手全属性 -{0}，持蓝/白鳞翻倍
 *   - 1991 (玲·沧吟星海):     技效时点全属性 +{0}，持任意龙鳞翻倍（早于 1992）
 *   - 1992 (玲·沧吟星海):     技效时点无龙鳞时附加红/黄/蓝三色龙鳞（晚于 1991、早于 1994）
 *   - 1993 (玲·沧吟星海):     技效时点 {0} 回合内用技附加 {1} 点真实伤害（经 `skillGate` + `specOps`，施法当回合即刻生效）
 *   - 1994 (玲·沧吟星海):     技效时点每有三色鳞下 {0} 回合先制 +{1}；持白鳞则对手下 {2} 回合锁切且先制失效（绑自身 `actsOn:'foe'`）
 *   - 1995 (婵·命定星缘):     技效时点解放全部龙鳞：每解放 1 种三色鳞获 1 回合免断/锁己强/锁敌弱；解放白鳞触发白鳞消失四项全消 + 5 项全反击爆发
 */
import {
  RULE_CHANNELS,
  SPEC_OP_PHASES,
  defineSpirit,
  registerSpiritPlugin,
  ensureTraitState,
  isPvpBattle,
  isApprox,
  getSelf,
  getFoe,
  effectiveMaxHpOf,
  STAT_KEYS,
  addStage,
} from '../kernel/index.mjs';
import {
  applyChanneledDamage,
  applyOutgoingAmp,
  clearFoeStatUps,
} from '../effects/ops.mjs';
import { putStatus, STATUS_LISTS } from '../effects/conditional-status.mjs';
import {
  STATUS_DEFS,
  CLIENT_STATUS_NAMES,
  engineStatusFromClient,
} from '../statuses.mjs';

const WUXIN_ID = 4500;
const eng = (idx) => engineStatusFromClient(idx);

const ALL_RANDOM_IDS = STATUS_LISTS[176].names
  .map((name) => eng(CLIENT_STATUS_NAMES.indexOf(name)))
  .filter(Boolean);
const CTRL_RANDOM_IDS = ALL_RANDOM_IDS.filter((id) => STATUS_DEFS[id]?.control);

export const WUXIN_1724_ASSUMPTION =
  '武心婵（1724）：在出战背包内（未消逝）全局阻断双方场下精灵体力与 PP 减少；龙系技能获本系 1.5 倍加成；首次登场获红/黄/蓝三色龙鳞（分别免疫伤害/异常/能力下降，于未被击败时脱鳞并消对手回合/强化/护盾护罩），三鳞全失时限 1 次获 3 回合白色龙鳞并解封第五技能；白鳞战阶末按免疫项反制，到期、离场或被第五解放均消除对手回合类效果、能力提升及护盾护罩。';

function safeStatusCtx(c) {
  if (typeof c?.log === 'function' && typeof c?.random === 'function') return c;
  return {
    ...c,
    log: typeof c?.log === 'function' ? c.log : () => {},
    random: typeof c?.random === 'function' ? c.random : Math.random,
  };
}

function hasWuxinSoulOrIcon(m) {
  return Boolean(
    m
    && m.monsterId === WUXIN_ID
    && !m.vanished
    && (m.traits?.length > 0 || m.soul?.id === 'effectIcon:1724'),
  );
}

/** S1: PvP 任一方出战背包存在未消逝武心婵（阵亡仍有效），双方场下精灵体力与 PP 均受保护。 */
export function hasWuxinBenchProtect(state) {
  if (!state || !isPvpBattle(state)) return false;
  for (const s of [0, 1]) {
    const list = Array.isArray(state.teams?.[s]) ? state.teams[s] : [state.fighters?.[s]];
    if (list.some((m) => hasWuxinSoulOrIcon(m))) return true;
  }
  return false;
}

export function getScales(f) {
  const st = f?.traitState?.['wuxin:scales'];
  const bits = st?.n ?? 0;
  const white = Boolean(bits & 8) && (st?.l ?? 0) > 0;
  const countTri = ((bits & 1) ? 1 : 0) + ((bits & 2) ? 1 : 0) + ((bits & 4) ? 1 : 0);
  return {
    red: Boolean(bits & 1),
    yellow: Boolean(bits & 2),
    blue: Boolean(bits & 4),
    white,
    countTri,
    any: Boolean(bits & 7) || white,
  };
}

export function grantTriScales(f, log) {
  const st = ensureTraitState(f);
  const rec = st['wuxin:scales'] ?? { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0 };
  rec.n = (rec.n ?? 0) | 7;
  st['wuxin:scales'] = rec;
  log?.(`${f.name} 获得红色、黄色、蓝色龙鳞`);
}

function recordWhiteProc(holder, bit) {
  const ts = ensureTraitState(holder);
  const wm = ts['wuxin:whiteProcs'] ?? { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0 };
  wm.n = (wm.n ?? 0) | bit;
  ts['wuxin:whiteProcs'] = wm;
}

/** 白色龙鳞消失四项全消：消除对手回合类效果、能力提升（经 `clearFoeStatUps`）、护盾与护罩。 */
function applyWhiteScaleDisappearStrip(self, foe, ctx) {
  if (!foe || foe.hp <= 0) return;
  ctx.clearRound?.(foe);
  clearFoeStatUps({ ...ctx, self, target: foe }, foe);
  ctx.clearShieldBarrier?.(foe);
}

/** 武心婵 (effectDes:215): 离场清除白色龙鳞时，触发消除对手回合类效果、能力提升及护盾护罩。 */
export function clearWuxinWhiteScaleOnSwitchOut(f, foe, ctx = {}) {
  const sc = f?.traitState?.['wuxin:scales'];
  if (!sc) return false;
  const hadWhite = Boolean(sc.n & 8) && (sc.l ?? 0) > 0;
  sc.n &= ~8;
  sc.l = 0;
  if (!hadWhite) return false;
  ctx.log?.(`${f.name} 离场，白色龙鳞消失，消除对手回合类效果、能力提升与护盾护罩`);
  applyWhiteScaleDisappearStrip(f, foe, ctx);
  return true;
}

export const wuxinchan4500 = defineSpirit({
  id: WUXIN_ID,
  slug: 'wuxinchan',
  name: '武心婵',
  soulId: 'effectIcon:1724',
  coreMoveIds: [28328, 28327, 36635, 36632, 36633, 36636, 36634, 36637, 28324, 28325, 28326],
  soulTextIncludes: ['红色龙鳞', '白色龙鳞'],
  families: ['meta-wuxin-1724'],
  assumptions: [WUXIN_1724_ASSUMPTION],

  state: {
    stay: ['wuxin:redPop', 'wuxin:yellowPop', 'wuxin:bluePop', 'wuxin:whiteProcs'],
    onLeave(f, switchCtx) {
      if (switchCtx?.reason === 'ko') return;
      if (f?.traitState) clearWuxinWhiteScaleOnSwitchOut(f, switchCtx?.foe, switchCtx ?? {});
    },
  },

  rules: {
    // S1: 背包存在未消逝武心婵时保护双方场下体力与 PP（死亡仍生效）
    [RULE_CHANNELS.BENCH_PROTECT_TEAM]: {
      priority: 10,
      fn: ({ state }) => hasWuxinBenchProtect(state),
    },

    // S5: 黄色/白色龙鳞免疫异常状态；黄鳞免疫后登记脱鳞标记，当回合不立即清 bit（留至 unbeatenEnd）
    [RULE_CHANNELS.BLOCKS_STATUS]: {
      priority: 10,
      fn: ({ fighter, battle, log }) => {
        if (!isPvpBattle(battle) || !fighter?.traitState) return false;
        const sc = getScales(fighter);
        if (!sc.yellow && !sc.white) return false;
        if (sc.white) {
          recordWhiteProc(fighter, 8);
          return true;
        }
        if (fighter.hp > 0) {
          ensureTraitState(fighter)['wuxin:yellowPop'] = { k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0 };
          log?.(`${fighter.name} 黄色龙鳞免疫了本次异常状态（将于未被击败时脱鳞并消除对手能力提升）`);
          return true;
        }
        return false;
      },
    },

    // S6: 蓝色/白色龙鳞免疫能力下降；蓝鳞免疫后登记脱鳞标记，当回合不立即清 bit（留至 unbeatenEnd）
    [RULE_CHANNELS.BLOCKS_STAT_DOWN]: {
      priority: 20,
      fn: ({ fighter, battle, log }) => {
        if (!isPvpBattle(battle) || !fighter?.traitState) return false;
        const sc = getScales(fighter);
        if (!sc.blue && !sc.white) return false;
        if (sc.white) {
          recordWhiteProc(fighter, 16);
          return true;
        }
        if (fighter.hp > 0) {
          ensureTraitState(fighter)['wuxin:bluePop'] = { k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0 };
          log?.(`${fighter.name} 蓝色龙鳞免疫了本次能力下降（将于未被击败时脱鳞并消除对手护盾护罩）`);
          return true;
        }
        return false;
      },
    },

    // S4: 红/白龙鳞免疫攻击伤害（Phase 9 BLOCK：尊重穿盔与挡伤失效，不被无视减伤/火土之烈岩穿透软化）
    [RULE_CHANNELS.IMMUNE_ATTACK_DAMAGE]: {
      priority: 20,
      fn: ({ target, state, log }) => {
        if (!isPvpBattle(state) || !target || target.hp <= 0) return false;
        const sc = getScales(target);
        if (!sc.red && !sc.white) return false;
        if (sc.white) {
          recordWhiteProc(target, 1);
          log?.(`${target.name} 白色龙鳞免疫了本次攻击伤害`);
          return true;
        }
        ensureTraitState(target)['wuxin:redPop'] = { k: 'mark', a: 1, p: 0, l: 0, b: 0, e: 0 };
        log?.(`${target.name} 红色龙鳞免疫了本次攻击伤害（将于未被击败时脱鳞并消除对手回合类效果）`);
        return true;
      },
    },

    // S4: 红/白龙鳞免疫固定伤害与百分比伤害（排除真实伤害、属性伤害、直接改血与额外行动伤害）
    [RULE_CHANNELS.IMMUNE_PINK]: {
      priority: 20,
      fn: ({ fighter, channel, state, meta, log }) => {
        if (!isPvpBattle(state) || !fighter || fighter.hp <= 0) return false;
        if (channel !== 'fixed' && channel !== 'percent') return false;
        if (meta?.extraAction) return false;
        const sc = getScales(fighter);
        if (!sc.red && !sc.white) return false;
        if (sc.white) {
          recordWhiteProc(fighter, channel === 'fixed' ? 2 : 4);
          log?.(`${fighter.name} 白色龙鳞免疫了本次${channel === 'fixed' ? '固定' : '百分比'}伤害`);
          return true;
        }
        ensureTraitState(fighter)['wuxin:redPop'] = { k: 'mark', a: 1, p: 0, l: 0, b: 0, e: 0 };
        log?.(`${fighter.name} 红色龙鳞免疫了本次${channel === 'fixed' ? '固定' : '百分比'}伤害（将于未被击败时脱鳞并消除对手回合类效果）`);
        return true;
      },
    },

    // M4-2: SE#1984 受到的攻击伤害额外减少（乘算「部分额外减伤」槽，不被加算增伤/负减伤溢出抵消）
    [RULE_CHANNELS.INCOMING_ATTACK_EXTRA_MUL]: {
      priority: 20,
      fn: ({ target, state }) => {
        if (!isPvpBattle(state) || !target?.effects?.length) return 1;
        let mul = 1;
        for (const e of target.effects) {
          if (e.kind === 'turn' && !e.delay && (e.turns == null || e.turns > 0) && e.spec?.op === 'wuxinExtraAtkReduce') {
            const pct = Math.max(0, Math.min(100, Number(e.spec.pct) || 0));
            mul *= (100 - pct) / 100;
          }
        }
        return mul;
      },
    },

    // SE#1994 动态三色龙鳞先制修正（实机 4/4 场证实失去全部三色鳞进入白鳞后不再享 +1 先制）
    [RULE_CHANNELS.PRIORITY_DELTA]: {
      priority: 10,
      fn: ({ fighter, state }) => {
        if (!isPvpBattle(state) || fighter?.monsterId !== 4500 || !fighter.effects?.length) return 0;
        const countTri = getScales(fighter).countTri;
        let delta = 0;
        for (const e of fighter.effects) {
          if (e?.id === 1994 && !e.delay && (e.turns == null || e.turns > 0) && e.spec?.op === 'priority' && e.spec.perTriScale != null) {
            delta += countTri * e.spec.perTriScale - e.spec.a;
          }
        }
        return delta;
      },
    },
  },

  specOps: {
    // M3-4: SE#1993 玲·沧吟星海 4 回合用技附加 300 点真实伤害（skillGate 保证施法当回合与后续回合各触发 1 次）
    wuxinTrueDmg: {
      phases: [SPEC_OP_PHASES.RUN_SPEC],
      run(spec, ctx) {
        if ((ctx.state?.boss ?? 0) !== 0 || !ctx.target || ctx.target.hp <= 0) return false;
        const amt = Math.max(0, Math.floor(Number(spec.amount) || 0));
        if (!(amt > 0)) return false;
        const td = ctx.damage(ctx.target, amt, { channel: 'trueDamage', source: ctx.self });
        ctx.log?.(`${ctx.target.name} 受到 ${td} 点真实伤害`);
        return td > 0;
      },
    },
  },

  timings: {
    onBattleStart(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
      const self = getSelf(ctx);
      if (!self) return false;
      ensureTraitState(self)['passive:dragonStab'] = { k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0 };
      return true;
    },

    onEntry(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
      const self = getSelf(ctx);
      if (!self) return false;
      const st = ensureTraitState(self);
      st['passive:dragonStab'] = { k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0 };
      if (!st['wuxin:inited']) {
        st['wuxin:inited'] = { k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0 };
        st['wuxin:fifthLocked'] = { k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0 };
        grantTriScales(self, ctx.log);
      }
      return true;
    },

    // S7: 战斗阶段结束时，白色龙鳞按当回合成功免疫项逐条反制（双控经 putStatus 尊重魂免控）
    battlePhaseEnd(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
      const self = getSelf(ctx);
      const foe = getFoe(ctx);
      if (!self || self.hp <= 0) return false;
      const sc = getScales(self);
      if (!sc.white) return false;
      const st = ensureTraitState(self);
      const procs = st['wuxin:whiteProcs']?.n ?? 0;
      if (st['wuxin:whiteProcs']) st['wuxin:whiteProcs'].n = 0;
      if (!procs) return false;

      if (procs & 1) {
        self.effects ??= [];
        self.effects.push({
          id: 1724,
          kind: 'turn',
          turns: null,
          hits: 1,
          shield: null,
          bind: 'self',
          origin: 'soul',
          spec: { op: 'outgoingMul', a: 2, attacksOnly: true },
        });
        ctx.log?.(`${self.name} 白色龙鳞反制：下次攻击伤害提升 100%`);
      }
      if ((procs & 2) && foe?.hp > 0) {
        applyChanneledDamage(ctx, foe, 300, 'fixed');
      }
      if ((procs & 4) && foe?.hp > 0) {
        applyChanneledDamage(ctx, foe, Math.floor(effectiveMaxHpOf(self) * 0.3), 'percent');
      }
      if ((procs & 8) && foe?.hp > 0) {
        const statusCtx = safeStatusCtx({ ...ctx, self, target: foe });
        const pool = [...CTRL_RANDOM_IDS];
        for (let i = 0; i < 2 && pool.length; i++) {
          const j = Math.floor(statusCtx.random() * pool.length);
          putStatus(statusCtx, 'foe', pool.splice(j, 1)[0], null);
        }
      }
      if ((procs & 16) && foe?.hp > 0) {
        if (!ctx.blocksStatDown?.(foe)) {
          for (const k of STAT_KEYS) {
            if (ctx.canStage?.(foe, -2) !== false) addStage(foe, k, -2);
          }
        }
      }
      return true;
    },

    // S7: 回合结束扣减白色龙鳞回合数；归零时消除对手回合类、能力提升（clearFoeStatUps）与护盾护罩
    turnEnd(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
      const self = getSelf(ctx);
      const foe = getFoe(ctx);
      if (!self || self.hp <= 0) return false;
      const sc = getScales(self);
      if (!sc.white) return false;
      const st = ensureTraitState(self);
      st['wuxin:scales'].l -= 1;
      if (st['wuxin:scales'].l <= 0) {
        st['wuxin:scales'].n &= ~8;
        st['wuxin:scales'].l = 0;
        ctx.log?.(`${self.name} 白色龙鳞消失，消除对手回合类、强化与护盾护罩`);
        applyWhiteScaleDisappearStrip(self, foe, ctx);
      }
      return true;
    },

    // S4 / S5 / S6 / S7: 新版未被击败时点统一脱鳞反消，且首次三色龙鳞全失时解封 3 回合白色龙鳞与第五技能
    unbeatenEnd(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
      const self = getSelf(ctx);
      const foe = getFoe(ctx);
      if (!self || self.hp <= 0) return false;
      const st = ensureTraitState(self);
      let acted = false;

      if (st['wuxin:redPop']?.a === 1) {
        st['wuxin:redPop'].a = 0;
        if (st['wuxin:scales']) st['wuxin:scales'].n &= ~1;
        if (foe?.hp > 0) ctx.clearRound?.(foe);
        ctx.log?.(`${self.name} 红色龙鳞消失，消除对手回合类效果`);
        acted = true;
      }
      if (st['wuxin:yellowPop']?.a === 1) {
        st['wuxin:yellowPop'].a = 0;
        if (st['wuxin:scales']) st['wuxin:scales'].n &= ~2;
        if (foe?.hp > 0) clearFoeStatUps({ ...ctx, self, target: foe }, foe);
        ctx.log?.(`${self.name} 黄色龙鳞消失，消除对手能力提升状态`);
        acted = true;
      }
      if (st['wuxin:bluePop']?.a === 1) {
        st['wuxin:bluePop'].a = 0;
        if (st['wuxin:scales']) st['wuxin:scales'].n &= ~4;
        if (foe?.hp > 0) ctx.clearShieldBarrier?.(foe);
        ctx.log?.(`${self.name} 蓝色龙鳞消失，消除对手护盾与护罩`);
        acted = true;
      }

      const sc = getScales(self);
      if (!sc.white && !st['once:wuxinWhite'] && st['wuxin:inited']?.a === 1 && sc.countTri === 0) {
        st['once:wuxinWhite'] = { k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0 };
        st['wuxin:scales'] = { k: 'counter', a: 1, p: 0, l: 3, b: 0, e: 0, n: 8 };
        if (st['wuxin:fifthLocked']) st['wuxin:fifthLocked'].a = 0;
        ctx.log?.(`${self.name} 三色龙鳞全部消失，获得 3 回合白色龙鳞并解封第五技能！`);
        acted = true;
      }
      if (self.effects?.length) {
        const curTri = getScales(self).countTri;
        for (const e of self.effects) {
          if (e?.id === 1994 && e.spec?.op === 'priority' && e.spec.perTriScale != null) {
            e.spec.a = curTri * e.spec.perTriScale;
          }
        }
      }
      return acted;
    },
  },

  sideEffects: {
    // 1984 (瓏啸·绛/瓏灵·绯): {0} 回合内受到的攻击伤害额外减少 {1}%（乘算额外减伤，不入加算槽；可被断回合）
    1984: {
      shape: 'tp',
      label: '受到攻击伤害额外减少',
      skillEffect(c, a, h) {
        if ((c.state?.boss ?? 0) !== 0 || !c.self) return false;
        h.grantTurn(c.self, 1984, a[0], { spec: { op: 'wuxinExtraAtkReduce', pct: a[1] } });
        c.log?.(`${c.self.name} ${a[0]} 回合内受到的攻击伤害额外减少 ${a[1]}%`);
        return true;
      },
    },

    // 1985 (瓏啸·绛/瓏灵·绯): 攻击伤害提升 {0}%（通用加算），持红/白鳞翻倍
    1985: {
      shape: 'p',
      label: '红白鳞翻倍增伤',
      outgoing(c, a) {
        if ((c.state?.boss ?? 0) !== 0) return false;
        const sc = getScales(c.self);
        const pct = (sc.red || sc.white) ? a[0] * 2 : a[0];
        return applyOutgoingAmp(c, pct, { extra: false });
      },
    },

    // 1986 (瓏啸·绛/瓏灵·绯): 技效时点附加 {0} 点固定伤害，持红/白鳞翻倍
    1986: {
      shape: 'n',
      label: '红白鳞翻倍固伤',
      skillEffect(c, a, h) {
        if ((c.state?.boss ?? 0) !== 0 || !c.target || c.target.hp <= 0) return false;
        const sc = getScales(c.self);
        const dmg = (sc.red || sc.white) ? a[0] * 2 : a[0];
        const dealt = h.hurt(c, c.target, { fixed: dmg }, 'fixed');
        c.log?.(`${c.target.name} 受到 ${dealt} 点固定伤害`);
        return true;
      },
    },

    // 1987 (瓏啸·绛/瓏灵·绯): 技效时点附加自身最大体力 {0}% 的百分比伤害，持红/白鳞翻倍
    1987: {
      shape: 'p',
      label: '红白鳞翻倍自身体力粉',
      skillEffect(c, a, h) {
        if ((c.state?.boss ?? 0) !== 0 || !c.target || c.target.hp <= 0) return false;
        const sc = getScales(c.self);
        const pct = (sc.red || sc.white) ? a[0] * 2 : a[0];
        const dealt = h.applyPink(c, c.target, Math.floor((effectiveMaxHpOf(c.self) * pct) / 100));
        c.log?.(`${c.target.name} 受到 ${dealt} 点百分比伤害`);
        return true;
      },
    },

    // 1988 (瓏灵·缃/瓏啸·缊): 技效时点随机附加 {0} 种异常，持黄/白鳞改为控制类异常
    1988: {
      shape: 'n',
      label: '黄白鳞改为双控',
      skillEffect(c, a) {
        if ((c.state?.boss ?? 0) !== 0 || !c.target || c.target.hp <= 0) return false;
        const sc = getScales(c.self);
        const statusCtx = safeStatusCtx(c);
        const pool = (sc.yellow || sc.white) ? [...CTRL_RANDOM_IDS] : [...ALL_RANDOM_IDS];
        for (let i = 0; i < a[0] && pool.length; i++) {
          const j = Math.floor(statusCtx.random() * pool.length);
          putStatus(statusCtx, 'foe', pool.splice(j, 1)[0], null);
        }
        return true;
      },
    },

    // 1990 (瓏灵·缥/瓏啸·绀): 技效时点对手全属性 -{0}，持蓝/白鳞翻倍
    1990: {
      shape: 'd',
      label: '蓝白鳞翻倍全弱化',
      skillEffect(c, a, h) {
        if ((c.state?.boss ?? 0) !== 0 || !c.target || c.target.hp <= 0) return false;
        const sc = getScales(c.self);
        const delta = (sc.blue || sc.white) ? -a[0] * 2 : -a[0];
        return h.buffAll(c, delta, c.target);
      },
    },

    // 1991 (玲·沧吟星海): 全属性 +{0}，持任意龙鳞翻倍（严格早于 SE#1992）
    1991: {
      shape: 'd',
      label: '持鳞翻倍全强化',
      after(c, a, h) {
        if ((c.state?.boss ?? 0) !== 0 || !c.self) return false;
        const sc = getScales(c.self);
        const delta = sc.any ? a[0] * 2 : a[0];
        return h.buffAll(c, delta, c.self);
      },
    },

    // 1992 (玲·沧吟星海): 无龙鳞时附加红、黄、蓝三色龙鳞（晚于 1991、早于 1994）
    1992: {
      shape: '',
      label: '无鳞补齐三色龙鳞',
      after(c) {
        if ((c.state?.boss ?? 0) !== 0 || !c.self) return false;
        const sc = getScales(c.self);
        if (!sc.any) {
          grantTriScales(c.self, c.log);
          return true;
        }
        return false;
      },
    },

    // 1993 (玲·沧吟星海): {0} 回合内每回合使用技能附加 {1} 点真实伤害（skillGate 施法当回合即刻触发）
    1993: {
      shape: 'tn',
      label: '用技附加真实伤害',
      after(c, a, h) {
        if ((c.state?.boss ?? 0) !== 0 || !c.self) return false;
        return h.skillGate(c, 1993, a[0], { op: 'wuxinTrueDmg', amount: a[1] });
      },
    },

    // 1994 (玲·沧吟星海): 每有三色鳞下 {0} 回合先制 +{1}；持白鳞则对手下 {2} 回合锁切且先制失效（绑自身）
    1994: {
      shape: 'tnt',
      label: '三色鳞提先制或白鳞锁切锁先',
      after(c, a, h) {
        if ((c.state?.boss ?? 0) !== 0 || !c.self) return false;
        const sc = getScales(c.self);
        let acted = false;
        if (sc.countTri > 0) {
          h.delayedAura(c, 1994, a[0], { op: 'priority', a: sc.countTri * a[1], perTriScale: a[1] }, c.self);
          acted = true;
        }
        if (sc.white) {
          h.delayedAura(c, 1994, a[2], { op: 'switchBlock', actsOn: 'foe' }, c.self);
          h.delayedAura(c, 1994, a[2], { op: 'priorityBlock', actsOn: 'foe' }, c.self);
          c.log?.(`${c.self.name} 持有白色龙鳞，${c.target.name} 下 ${a[2]} 回合无法主动切换且先制失效`);
          acted = true;
        }
        return acted;
      },
    },

    // 1995 (婵·命定星缘): 解放全部龙鳞；释放白鳞同步触发白鳞消失四项全消 + 5 项全反击爆发
    1995: {
      shape: '',
      label: '解放全部龙鳞',
      after(c, _a, h) {
        if ((c.state?.boss ?? 0) !== 0 || !c.self) return false;
        const sc = getScales(c.self);
        const st = ensureTraitState(c.self);
        const triCount = sc.countTri;
        const hadWhite = sc.white;
        if (st['wuxin:scales']) {
          st['wuxin:scales'].n = 0;
          st['wuxin:scales'].l = 0;
        }
        if (triCount > 0) {
          c.self.effects ??= [];
          c.self.effects.push({ id: 821, kind: 'round', turns: triCount, hits: null, shield: null, bind: 'self' });
          h.grantTurn(c.self, 1995, triCount, { spec: { op: 'lockStatUp' } });
          if (c.target?.hp > 0) {
            h.grantTurn(c.target, 1995, triCount, { spec: { op: 'lockStatDown' } });
          }
          c.log?.(`${c.self.name} 解放 ${triCount} 种三色龙鳞，获得 ${triCount} 回合回合类与能力提升保护并锁定对手能力下降`);
        }
        if (hadWhite) {
          // 白鳞因被解放而消失：同步触发四项全消（回合类 + 能力提升 + 护盾护罩）
          c.log?.(`${c.self.name} 解放白色龙鳞，触发白鳞消失四项全消并爆发全反击收益`);
          applyWhiteScaleDisappearStrip(c.self, c.target, c);
          h.grantTurn(c.self, 1995, null, { hits: 1, spec: { op: 'outgoingMul', a: 2, attacksOnly: true } });
          if (c.target?.hp > 0) {
            h.hurt(c, c.target, { fixed: 300 }, 'fixed');
            h.applyPink(c, c.target, Math.floor(effectiveMaxHpOf(c.self) * 0.3));
            const statusCtx = safeStatusCtx(c);
            const pool = [...CTRL_RANDOM_IDS];
            for (let i = 0; i < 2 && pool.length; i++) {
              const j = Math.floor(statusCtx.random() * pool.length);
              putStatus(statusCtx, 'foe', pool.splice(j, 1)[0], null);
            }
            h.buffAll(c, -2, c.target);
          }
        }
        return triCount > 0 || hadWhite;
      },
    },
  },
});

registerSpiritPlugin(wuxinchan4500, { replace: true });
