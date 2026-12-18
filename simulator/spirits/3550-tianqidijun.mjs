/**
 * #3550 天启帝君 (effectIcon:849) — Single-file autonomous spirit plugin.
 *
 * - 魂印（`effectIcon:849` / `effectId:1128`，仅「帝君之阵」boss 有效，其余 boss 无效）：
 *   1. 帝君之罚（onDeploy，boss 无效）：出战后对对方所有不在场存活（且未消逝）精灵附加其最大体力 1/3 真实伤害
 *      （致死留 1 血；之后削弱为 1/9；被第五 `纵横三千界` 击杀重置为 1/3；受 `isBenchProtected` 场下保护阻断）。
 *   2. 帝君之赐（onDeploy，boss 无效）：出战后恢复己方所有不在场存活（且未消逝）精灵最大体力 1/3
 *      （之后削弱为 1/9；被第五击杀重置为 1/3）。
 *   3. 帝君之援（ON_ENTRY_PRE_SOUL，boss 无效）：位于出战背包（未消逝）时，己方满血精灵登场当回合全技能先制 +1
 *      （在场下触发时受 `isOffFieldTargetBlocked` 与 `OFF_FIELD_INTERCEPT` 约束，并联动 `dihuangTaoBenchTarget`）。
 *   4. 帝君之御（BLOCKS_STATUS / FULL_PINK_RESIST / IMMUNE_PINK / modifyDamage，boss 无效）：
 *      免疫固定伤害、百分比伤害与异常状态，且固定/百分比伤害抗性始终视为 100%（不免白字真伤）。
 *   5. 帝君之阵（modifyOutgoing / modifyIncoming / afterSkill，boss 有效）：
 *      - 己方每有 1 只阵亡精灵，自身受攻击伤害 -10%、造伤 +10%（上限 50%）；
 *      - 对方每有 1 只不在场存活精灵，自身使用技能后恢复 1/10 最大体力并附加实际恢复量的百分比伤害。
 *   6. 帝君之威（turnStart，boss 无效）：
 *      - 自身为己方最后 1 只存活精灵时，当回合自身回合类效果无法被消除（`lockRound`）；
 *      - 对手为敌方最后 1 只存活精灵时，使对手无法通过自身技能恢复体力（`healBlock`，不封非技能回血）。
 *   7. 帝君之殒（onKo，boss 无效）：
 *      - 被击败后 30% 概率（经 `applyHeroPreceptChance` 概率两极化）令对方 1 只不在场存活（未消逝）精灵直接死亡
 *        （无视武心婵后台防扣血保护、锁死圣光灵神 3311 `once:lingshenRebirth` 复活资格，并同步队伍存亡计数）。
 * - 专属核心技能 SideEffects（共享 SE `1208/1304` 留 `meta-batch4b.mjs`，`1303` 留 `meta-batch4a.mjs`，`1297/1307/1316/1317` 留 `conditional*.mjs`）：
 *   - 1298 (天地尽灭): `skillEffect` 消强（经 `clearFoeStatUps`），成功则 PvP 下扣敌方随机 1 只不在场精灵 1/4 最大体力（留 1 血，受 `isBenchProtected` 约束）
 *   - 1299 (轮回之狱): 3 回合内对手攻击伤害 < 300 扣敌所有不在场精灵 100 血（留 1 血，受 `isBenchProtected` 约束）；对手用属性技回己所有不在场精灵 100 血
 *   - 1300 (轮回之狱): 3 回合内受攻击伤害 -50%；受击红伤 > 280 随机附 2 种异常，未触发（含红伤 ≤ 280 或异常均失败）则消除对手回合类效果
 *   - 1302 (终焉时刻): 全属性 +1，50% 概率（经 `applyHeroPreceptChance`）翻倍为 +2，未触发则吸取对手能力提升状态
 *   - 1305 (天君启示录): 己方每有 1 只存活回 100 血，每有 1 只死亡附 100 点固定伤害（boss 有效）
 *   - 1306 (纵横三千界): 造成伤害 < 350 则扣敌所有未出场精灵 100 血（留 1 血，受 `isBenchProtected` 约束）
 *   - 1308 (纵横三千界): 击败对手则自身下 1 次登场时帝君之罚与帝君之赐效果不削弱（恢复全额 1/3）
 */
import {
  RULE_CHANNELS,
  SPEC_OP_PHASES,
  defineSpirit,
  registerSpiritPlugin,
  queryRuleAny,
  ensureTraitState,
  isPvpBattle,
  isApprox,
  getSelf,
  getFoe,
  getRound,
  healSafe,
  effectiveMaxHpOf,
  hasTraitOp,
  STAT_KEYS,
  reconcileObservedStageRoll,
  pickDistinct,
} from '../kernel/index.mjs';
import {
  applyChanneledDamage,
  clearFoeStatUps,
  isBenchActive,
  isBenchProtected,
} from '../effects/ops.mjs';
import { putStatus, STATUS_LISTS } from '../effects/conditional-status.mjs';
import { takeFoeUp } from '../effects/conditional-stage.mjs';
import { isOffFieldTargetBlocked } from '../effects/spec-op-handlers.mjs';
import { applyHeroPreceptChance } from '../equipment/characteristics.mjs';
import { CLIENT_STATUS_NAMES, engineStatusFromClient } from '../statuses.mjs';

export const TIANQI_ID = 3550;

const TIANQI_RANDOM_STATUS_POOL = STATUS_LISTS[176].names
  .map((name) => engineStatusFromClient(CLIENT_STATUS_NAMES.indexOf(name)))
  .filter(Boolean);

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

function syncTeamAliveCounts(state) {
  if (!Array.isArray(state?.teams)) return;
  for (let side = 0; side < 2; side++) {
    const team = state.teams[side] || [];
    let alive = 0;
    let dead = 0;
    for (const m of team) {
      if (!m || m.vanished) continue;
      if (m.hp > 0) alive++;
      else dead++;
    }
    for (const m of team) {
      if (!m) continue;
      m.teamAlive = alive;
      m.teamDead = dead;
    }
  }
}

function safeStatusCtx(ctx) {
  if (typeof ctx?.log === 'function' && typeof ctx?.random === 'function') return ctx;
  return {
    ...ctx,
    log: typeof ctx?.log === 'function' ? ctx.log : () => {},
    random: typeof ctx?.random === 'function' ? ctx.random : Math.random,
  };
}

/** True when `f` is a non-vanished #3550 天启帝君 with active soul (effectIcon:849). */
export function hasTianqiSoul(f) {
  if (!f || f.monsterId !== TIANQI_ID || f.vanished) return false;
  return hasTraitOp(f, 'spirit:3550:onDeploy')
    || hasTraitOp(f, 'tianqiEntry')
    || Boolean(f.traits?.length > 0 && (f.soul?.id == null || f.soul.id === 'effectIcon:849'));
}

/** True when `side` has a non-vanished #3550 天启帝君 with active soul in the battle bag (PvP). */
export function hasBagTianqi(state, side) {
  if (!state || !isPvpBattle(state) || side < 0 || side > 1) return false;
  return teamOf(state, side).some((m) => hasTianqiSoul(m));
}

export const tianqidijun3550 = defineSpirit({
  id: TIANQI_ID,
  slug: 'tianqidijun',
  name: '天启帝君',
  soulId: 'effectIcon:849',
  coreMoveIds: [31577, 25898, 25899, 31581, 31582, 31580],
  soulTextIncludes: ['帝君之罚', '帝君之御'],
  families: ['meta-tianqi-849'],
  assumptions: [
    '天启帝君（849）：出战对敌方场下 1/3（后续 1/9，第五击杀重置）真伤（留 1 血、受场下保护阻断）并回己方场下 1/3 血；在包己方满血登场当回合先制 +1；免疫固伤/粉伤/异常且固/百抗恒视 100%；阵亡增减伤 ±10%/只（上限 50%，boss 有效）；对方每只场下存活攻后回 1/10 血并附实际回复量百分比伤害（boss 有效）；残局独活免断回合、敌独活封技能回血；阵亡 30%（受英雄之诫压制）令敌场下 1 只直接阵亡并锁死灵神复活。',
  ],

  rules: {
    // S4 帝君之御：PvP 免疫异常状态（取代 metaBatch4BBlocks 3550 分支）
    [RULE_CHANNELS.BLOCKS_STATUS]: {
      priority: 40,
      fn: ({ fighter, battle, state }) => isPvpBattle(battle ?? state) && hasTianqiSoul(fighter),
    },

    // S4 帝君之御：PvP 固定伤害与百分比伤害抗性始终视为 100%（双层防线：无视免粉但吃抗性的效果仍归零）
    [RULE_CHANNELS.FULL_PINK_RESIST]: {
      priority: 20,
      fn: ({ fighter, channel, state, log }) => {
        if (!isPvpBattle(state) || !hasTianqiSoul(fighter)) return false;
        if (channel && channel !== 'fixed' && channel !== 'percent') return false;
        log?.(`${fighter.name} 帝君之御生效，固定/百分比伤害抗性视为 100%`);
        return true;
      },
    },

    // S4 帝君之御：PvP 免疫固定伤害与百分比伤害（统一供粉伤管线及 13311 SE#2608/2609 等查询）
    [RULE_CHANNELS.IMMUNE_PINK]: {
      priority: 25,
      fn: ({ fighter, channel, state, log }) => {
        if (!isPvpBattle(state) || !hasTianqiSoul(fighter)) return false;
        if (channel && channel !== 'fixed' && channel !== 'percent') return false;
        log?.(`${fighter.name} 帝君之御免疫固定与百分比伤害`);
        return true;
      },
    },

    // S3 帝君之援：PvP 背包存在未消逝 3550 时，己方满血登场精灵当回合全技能先制 +1（取代 engine.mjs:1910-1917）
    [RULE_CHANNELS.ON_ENTRY_PRE_SOUL]: {
      priority: 40,
      fn: ({ state, side, fighter, log, dihuangTaoBenchTarget }) => {
        if (!state || !isPvpBattle(state) || !fighter || fighter.hp <= 0) return false;
        if (side == null || side < 0 || side > 1) return false;
        if (!hasBagTianqi(state, side)) return false;
        const maxHp = effectiveMaxHpOf(fighter) || fighter.maxHp || 0;
        if (!(fighter.hp >= maxHp && maxHp > 0)) return false;

        const benchTianqi = fighter.monsterId !== TIANQI_ID;
        if (benchTianqi) {
          if (isOffFieldTargetBlocked(state)) return false;
          if (queryRuleAny(RULE_CHANNELS.OFF_FIELD_INTERCEPT, { state, sourceSide: side, targetSide: side, log })) {
            return false;
          }
        }

        fighter.effects ??= [];
        const alreadyGranted = fighter.effects.some(
          (e) => e.id === 849 && e.origin === 'soul' && e.spec?.op === 'priority' && e.turns === 1,
        );
        if (alreadyGranted) return false;

        fighter.effects.push({
          id: 849,
          kind: 'turn',
          turns: 1,
          hits: null,
          shield: null,
          bind: 'self',
          origin: 'soul',
          spec: { op: 'priority', a: 1 },
        });
        log?.(`${fighter.name} 触发帝君之援，当回合全技能先制+1`);
        dihuangTaoBenchTarget?.(state, side, TIANQI_ID, log);
        return true;
      },
    },
  },

  timings: {
    // S1 帝君之罚 + S2 帝君之赐（boss 无效）
    onDeploy(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx) || !ctx.state?.teams) return false;
      const self = getSelf(ctx);
      if (!self) return false;
      const side = ctx.side ?? findSide(ctx.state, self);
      if (side < 0) return false;

      const ts = ensureTraitState(self);
      const firstOrNoDecay = !ts['tianqi:entered'] || ts['tianqi:noDecay']?.a === 1;
      const frac = firstOrNoDecay ? 3 : 9;
      ts['tianqi:entered'] = { k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0 };
      if (ts['tianqi:noDecay']) ts['tianqi:noDecay'].a = 0;

      // S1 帝君之罚：对方场下存活且未消逝精灵受 1/3（或 1/9）最大体力真伤（留 1 血；受场下保护阻断）
      const foeSide = 1 - side;
      const foeAct = ctx.state.active?.[foeSide];
      let foeHit = 0;
      if (!isBenchProtected(ctx.state, foeSide)) {
        for (let k = 0; k < ctx.state.teams[foeSide].length; k++) {
          const m = ctx.state.teams[foeSide][k];
          if (k !== foeAct && isBenchActive(m) && m.hp > 1) {
            const cut = Math.floor(effectiveMaxHpOf(m) / frac);
            m.hp = Math.max(1, m.hp - cut);
            foeHit++;
          }
        }
      }

      // S2 帝君之赐：己方场下存活且未消逝精灵恢复 1/3（或 1/9）最大体力
      const myAct = ctx.state.active?.[side];
      let myHeal = 0;
      for (let k = 0; k < ctx.state.teams[side].length; k++) {
        const m = ctx.state.teams[side][k];
        if (k !== myAct && isBenchActive(m)) {
          const maxHp = effectiveMaxHpOf(m);
          m.hp = Math.min(maxHp, m.hp + Math.floor(maxHp / frac));
          myHeal++;
        }
      }

      if (foeHit || myHeal) {
        ctx.log?.(`${self.name} 发动帝君之罚/赐（1/${frac}）：重创敌方 ${foeHit} 只、回复己方 ${myHeal} 只场下精灵`);
      }
      return true;
    },

    // S6 帝君之威（boss 无效）：己方独活免断回合；敌方独活封技能回血 (healBlock)
    turnStart(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
      const self = getSelf(ctx);
      const foe = getFoe(ctx);
      if (!self || self.hp <= 0) return false;
      let acted = false;
      if ((self.teamAlive ?? 1) === 1) {
        self.effects ??= [];
        self.effects.push({
          id: 849, kind: 'turn', turns: 1, hits: null, shield: null, bind: 'self', origin: 'soul',
          spec: { op: 'lockRound' },
        });
        acted = true;
      }
      if (foe && foe.hp > 0 && (foe.teamAlive ?? 1) === 1) {
        foe.effects ??= [];
        foe.effects.push({
          id: 849, kind: 'turn', turns: 1, hits: null, shield: null, bind: 'target', origin: 'soul',
          spec: { op: 'healBlock' },
        });
        acted = true;
      }
      return acted;
    },

    // S4 帝君之御（boss 无效，独立 modifyDamage 兜底）
    modifyDamage(ctx) {
      if (!isPvpBattle(ctx)) return false;
      if (ctx.channel === 'fixed' || ctx.channel === 'percent') {
        ctx.incomingMul = 0;
        return true;
      }
      return false;
    },

    // S5-1 帝君之阵（boss 有效）：己方每阵亡 1 只，自身造伤 +10%（上限 50%）
    modifyOutgoing(ctx) {
      const self = getSelf(ctx);
      const dead = Math.min(5, Math.max(0, self?.teamDead ?? 0));
      if (dead > 0) {
        ctx.outgoingMul *= (100 + dead * 10) / 100;
        return true;
      }
      return false;
    },

    // S5-1 帝君之阵（boss 有效）：己方每阵亡 1 只，自身受攻击伤害 -10%（上限 50%）
    modifyIncoming(ctx) {
      const self = getSelf(ctx);
      const dead = Math.min(5, Math.max(0, self?.teamDead ?? 0));
      if (dead > 0) {
        ctx.incomingMul *= Math.max(0.5, (100 - dead * 10) / 100);
        return true;
      }
      return false;
    },

    // S5-2 帝君之阵（boss 有效）：对方每有 1 只不在场存活精灵，使用技能后恢复 1/10 最大体力并附实际恢复量百分比伤害
    afterSkill(ctx) {
      if (isApprox(ctx)) return false;
      const self = getSelf(ctx);
      const foe = getFoe(ctx);
      if (!self || self.hp <= 0 || !foe) return false;

      let foeBenchAlive = 0;
      if (ctx.state?.teams) {
        const foeSide = findSide(ctx.state, foe);
        if (foeSide >= 0) {
          const foeAct = ctx.state.active?.[foeSide];
          for (let k = 0; k < ctx.state.teams[foeSide].length; k++) {
            if (k !== foeAct && isBenchActive(ctx.state.teams[foeSide][k])) foeBenchAlive++;
          }
        }
      } else {
        foeBenchAlive = Math.max(0, (foe.teamAlive ?? 1) - (foe.hp > 0 ? 1 : 0));
      }

      if (foeBenchAlive > 0) {
        const want = Math.floor((effectiveMaxHpOf(self) * foeBenchAlive) / 10);
        const gained = healSafe(ctx, self, want);
        if (gained > 0 && foe.hp > 0) {
          applyChanneledDamage(ctx, foe, gained, 'percent');
        }
        return true;
      }
      return false;
    },

    // S7 帝君之殒（boss 无效）：被击败后 30%（受英雄之诫两极化）令敌方随机 1 只不在场存活（未消逝）精灵直接死亡
    // 注：属于直接令场下精灵死亡类特殊机制，无视武心婵防扣血保护，且永久锁死圣光灵神 (3311) 魂印复活资格
    onKo(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx) || !ctx.state?.teams) return false;
      const self = getSelf(ctx);
      if (!self) return false;
      const side = ctx.side ?? findSide(ctx.state, self);
      if (side < 0) return false;

      const foeSide = 1 - side;
      const foeAct = ctx.state.active?.[foeSide];
      const bench = ctx.state.teams[foeSide].filter((m, k) => k !== foeAct && isBenchActive(m));
      if (!bench.length) return false;

      const effChance = applyHeroPreceptChance(self, 30);
      if (!(effChance > 0)) return false;
      const rand = typeof ctx.random === 'function' ? ctx.random : Math.random;
      if (effChance < 100 && !(rand() * 100 < effChance)) return false;

      const victim = bench[Math.floor(rand() * bench.length)];
      victim.hp = 0;
      if (victim.monsterId === 3311) {
        ensureTraitState(victim)['once:lingshenRebirth'] = {
          k: 'mark', a: 1, p: 0, l: 1, b: getRound(ctx), e: 0,
        };
      }
      syncTeamAliveCounts(ctx.state);
      ctx.log?.(`${self.name} 帝君之殒触发！敌方场下 ${victim.name} 直接阵亡！`);
      return true;
    },
  },

  specOps: {
    // SE#1299 轮回之狱：对手攻伤 < 300 扣敌所有不在场 100 血（留 1 血）；对手用属性技回己所有不在场 100 血
    tianqi1299Prison: {
      phases: [SPEC_OP_PHASES.FOE_ATTACK, SPEC_OP_PHASES.FOE_STATUS],
      run(_spec, ctx) {
        if (!isPvpBattle(ctx) || !ctx.state?.teams || !ctx.self || ctx.self.hp <= 0) return false;
        const cat = Number(ctx.move?.Category);
        if (cat === 4) {
          const mySide = findSide(ctx.state, ctx.self);
          if (mySide < 0) return false;
          const act = ctx.state.active?.[mySide];
          let healCnt = 0;
          for (let k = 0; k < ctx.state.teams[mySide].length; k++) {
            const m = ctx.state.teams[mySide][k];
            if (k !== act && isBenchActive(m)) {
              const maxHp = effectiveMaxHpOf(m);
              m.hp = Math.min(maxHp, m.hp + 100);
              healCnt++;
            }
          }
          if (healCnt > 0) ctx.log?.(`${ctx.self.name} 轮回之狱触发，为己方 ${healCnt} 只不在场精灵恢复 100 点体力`);
          return healCnt > 0;
        }
        if ((cat === 1 || cat === 2) && (ctx.dealt ?? 0) < 300) {
          const foeSide = findSide(ctx.state, ctx.target);
          if (foeSide < 0 || isBenchProtected(ctx.state, foeSide)) return false;
          const act = ctx.state.active?.[foeSide];
          let hitCnt = 0;
          for (let k = 0; k < ctx.state.teams[foeSide].length; k++) {
            const m = ctx.state.teams[foeSide][k];
            if (k !== act && isBenchActive(m) && m.hp > 1) {
              m.hp = Math.max(1, m.hp - 100);
              hitCnt++;
            }
          }
          if (hitCnt > 0) ctx.log?.(`${ctx.self.name} 轮回之狱触发，削减敌方 ${hitCnt} 只不在场精灵 100 点体力`);
          return hitCnt > 0;
        }
        return false;
      },
    },

    // SE#1300 轮回之狱：受击红伤 > 280 随机附 2 种异常，异常均未触发则消除对手回合类效果（实机抓包验证：红伤 ≤ 280 不触发该条件句）
    tianqi1300HitCounter: {
      phases: [SPEC_OP_PHASES.HIT],
      run(spec, ctx) {
        if (!isPvpBattle(ctx) || !ctx.self || ctx.self.hp <= 0 || !ctx.target || ctx.target.hp <= 0) return false;
        const thresh = spec?.thresh ?? 280;
        const count = spec?.count ?? 2;
        const dealt = ctx.dealt ?? 0;
        if (!(dealt > thresh)) return false;
        let anyInflicted = false;
        const sc = safeStatusCtx(ctx);
        const picked = pickDistinct(TIANQI_RANDOM_STATUS_POOL, count, sc.random);
        for (const sid of picked) {
          if (putStatus(sc, 'foe', sid, null)) anyInflicted = true;
        }
        if (!anyInflicted) {
          ctx.clearRound?.(ctx.target);
          ctx.log?.(`${ctx.self.name} 轮回之狱异常未触发，消除 ${ctx.target.name} 回合类效果`);
        }
        return true;
      },
    },
  },

  sideEffects: {
    // 1298 (天地尽灭): skillEffect 消除对手能力提升状态，消除成功则 PvP 下扣除对方场下随机 1 只精灵最大体力 1/4（留 1 血）
    1298: {
      shape: '',
      label: '消强并扣敌随机场下1/4体力',
      skillEffect(c) {
        const cleared = clearFoeStatUps(c, c.target).changed;
        if (!cleared) return false;
        c.log?.(`${c.target.name} 的能力提升被清除`);
        if (isPvpBattle(c) && c.state?.teams) {
          const foeSide = findSide(c.state, c.target);
          if (foeSide >= 0 && !isBenchProtected(c.state, foeSide)) {
            const act = c.state.active?.[foeSide];
            const bench = c.state.teams[foeSide].filter((m, k) => k !== act && isBenchActive(m));
            if (bench.length) {
              const rand = typeof c.random === 'function' ? c.random : Math.random;
              const victim = bench[Math.floor(rand() * bench.length)];
              const cut = Math.floor(effectiveMaxHpOf(victim) / 4);
              const before = victim.hp;
              victim.hp = Math.max(1, victim.hp - cut);
              c.log?.(`${c.self.name} 消强成功，扣除敌方场下 ${victim.name} ${before - victim.hp} 点体力（剩余 ${victim.hp}）`);
            }
          }
        }
        return true;
      },
    },

    // 1299 (轮回之狱): 3 回合内对手攻伤 < 300 扣敌所有不在场 100 血（留 1 血），对手用属性技回己所有不在场 100 血
    1299: {
      shape: '',
      label: '轮回之狱（低伤扣场下/属技回场下）',
      after(c, _a, h) {
        if (!isPvpBattle(c)) return false;
        h.grantTurn(c.self, 1299, 3, { spec: { op: 'tianqi1299Prison' } });
        return true;
      },
    },

    // 1300 (轮回之狱): {0} 回合内受攻击伤害减少 {1}%；受击红伤高于 {2} 随机附 {3} 种异常，未触发则消除对手回合类效果
    1300: {
      shape: 'tpnn',
      label: '轮回之狱（减伤与高伤反控/断回合）',
      after(c, a, h) {
        if (!isPvpBattle(c)) return false;
        h.grantTurn(c.self, 1300, a[0], { spec: { op: 'incoming', kind: 'attack', pct: a[1] } });
        h.grantTurn(c.self, 1300, a[0], { spec: { op: 'tianqi1300HitCounter', thresh: a[2], count: a[3] } });
        return true;
      },
    },

    // 1302 (终焉时刻): 全属性 +{0}，{1}% 概率翻倍（经英雄之诫两极化），未触发则吸取对手能力提升状态（boss 有效）
    1302: {
      shape: 'dc',
      label: '全属性强化或翻倍吸强',
      after(c, a, h) {
        const effChance = applyHeroPreceptChance(c.self, a[1]);
        const falseOps = [{ fighter: c.self, delta: a[0] }];
        if (c.target?.stages) {
          for (const k of STAT_KEYS) {
            const pos = Number(c.target.stages[k] ?? 0);
            if (pos > 0) {
              falseOps.push({ fighter: c.target, delta: -pos, keys: [k] });
              falseOps.push({ fighter: c.self, delta: pos, keys: [k] });
            }
          }
        }
        const doubled = reconcileObservedStageRoll(c, effChance, [{ fighter: c.self, delta: a[0] * 2 }], falseOps);
        if (doubled) {
          h.buffAll(c, a[0] * 2, c.self);
        } else {
          h.buffAll(c, a[0], c.self);
          takeFoeUp({ ...c, h });
        }
        return true;
      },
    },

    // 1305 (天君启示录): 己方每有 1 只精灵存活恢复 {0} 点体力，每有 1 只精灵死亡附加 {1} 点固定伤害（boss 有效）
    1305: {
      shape: 'nn',
      label: '按队伍存亡回血与附固伤',
      after(c, a, h) {
        const alive = Math.max(0, c.self.teamAlive ?? 1);
        const dead = Math.max(0, c.self.teamDead ?? 0);
        let acted = false;
        if (alive > 0 && c.self.hp > 0) {
          h.skillHeal(c, c.self, alive * a[0]);
          acted = true;
        }
        if (dead > 0 && c.target?.hp > 0) {
          h.hurt(c, c.target, { fixed: dead * a[1] }, 'fixed');
          acted = true;
        }
        return acted;
      },
    },

    // 1306 (纵横三千界): 造成伤害低于 350 则减少对手所有未出场精灵 100 点体力（留 1 血，受场下保护阻断）
    1306: {
      shape: '',
      label: '低伤扣敌方所有场下100体力',
      after(c) {
        if (!isPvpBattle(c) || !((c.dealt ?? 0) < 350) || !c.state?.teams) return false;
        const foeSide = findSide(c.state, c.target);
        if (foeSide < 0 || isBenchProtected(c.state, foeSide)) return false;
        const act = c.state.active?.[foeSide];
        let hitCnt = 0;
        for (let k = 0; k < c.state.teams[foeSide].length; k++) {
          const m = c.state.teams[foeSide][k];
          if (k !== act && isBenchActive(m) && m.hp > 1) {
            m.hp = Math.max(1, m.hp - 100);
            hitCnt++;
          }
        }
        if (hitCnt > 0) c.log?.(`${c.self.name} 纵横三千界触发，削减敌方 ${hitCnt} 只不在场精灵 100 点体力`);
        return hitCnt > 0;
      },
    },

    // 1308 (纵横三千界): 击败对手则自身下 1 次登场时帝君之罚和帝君之赐效果不会削弱（重置为 1/3）
    1308: {
      shape: '',
      label: '击败重置下次登场全额1/3地图炮与回血',
      after(c) {
        if (!isPvpBattle(c)) return false;
        if (c.targetHpBefore > 0 && c.target?.hp <= 0) {
          ensureTraitState(c.self)['tianqi:noDecay'] = {
            k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0,
          };
          c.log?.(`${c.self.name} 击败对手，下 1 次登场时帝君之罚与帝君之赐恢复为全额 1/3`);
          return true;
        }
        return false;
      },
    },
  },
});

registerSpiritPlugin(tianqidijun3550, { replace: true });
