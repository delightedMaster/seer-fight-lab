/**
 * #4800 无极圣武 (effectIcon:2009) — Single-file autonomous spirit plugin.
 *
 * - 魂印（PVP，boss 无效，`effectIcon:2009`）：
 *   1. S1 战斗开始时（`onBattleStart` / `onEntry` 兜底）：
 *      按己方其他队友的特性与魂印是否含概率 ≤50% 异常附加（不含 +1、含 -1，上限 5，1v1 无队友默认 3）
 *      获得「英雄之耀」（下场保留），每层将自身双攻差值的 15% 累加至双防、速度与体力上限。
 *   2. S2 登场时（`onEntry`）：为对手附加等同「英雄之耀」层数的「武诛」（上限 5 回合，下场不保留）。
 *   3. S3 背包常驻（`RULE_CHANNELS.ON_ENTRY_POST_SOUL`，死亡亦生效、被消逝无效，受封场下与水之掩藏限制）：
 *      双方精灵登场魂印完成后均受 1 回合「砥砺」（id:31）；触发成功获 3 回合「亮节」，未触发被附 3 回合「威怯」。
 *   4. S4 常驻攻击穿透（`RULE_CHANNELS.STAGE_VIEW` + `modifyOutgoing`）：
 *      攻击技能无视对手能力提升（同步接入先手权速度比较）、护盾承伤与攻击免疫。
 *   5. S5 / S6 使用攻击技能时（使用级，命中 `afterAttack` 与被不可穿盔/龙威判无效/未命中 `RULE_CHANNELS.ON_SKILL_FAILED` 均结算）：
 *      - 对手无「武诛」：出手后为对手附加等同「英雄之耀」层数的「武诛」（对阵无极先制 -2 via `PRIORITY_DELTA`）；
 *      - 对手有「武诛」：引爆并消除「武诛」：
 *        ① 每回合武诛攻伤 +20%（通用加算）；
 *        ② 视敌防御强化为弱化（不视速度强化为弱）；
 *        ③ 视己双攻弱化为敌防御弱化（叠加封顶 -6）；
 *        ④ 对手每 100 护盾/护罩额外增伤 +10%（乘算，上限 100%）；
 *        ⑤ 本次攻击无视攻击免疫成功时附加 3 回合「威怯」。
 *   6. 免 PP 规则（`RULE_CHANNELS.FREE_PP_SLOT`）：英雄之耀 ≥3 层时，29149/29150/38086 无视 0 PP 限制。
 *
 * - 专属核心技能 SideEffects（13 项；共享 SE #58/191/525/697/762/776/843/849/920/945/971/972/1014/1208/1395/1663/1709/2148/2245 保留在共享模块）：
 *   - 783  (神武天灵):     3 回合内自身能力提升被消除或吸取时附加对手最大体力 1/3 百分比伤害
 *   - 1955 (耀武辉遗):     恢复己方所有不在场未消逝精灵 650 点体力
 *   - 2195 (鋭武铭戈):     技能效果时点消除对手回合类效果，成功则对手下 2 回合先制 -2（绑对手）
 *   - 2237 (振武扶危):     自身为最后一只存活精灵时，对方每多存活 1 只威力 +65
 *   - 2252 (圣武·虚极拓世): 击败对手后自身获得 2 次不可传承异常免疫（绑自身）
 *   - 2274 (乱武天傀):     恢复自身全部技能 PP，每恢复 1 点吸取对手 40 点固定体力
 *   - 2342 (鋭武铭戈):     技能效果时点经 `clearFoeStatUps` 消除对手能力提升，每消除 1 级附加 40 点固定伤害
 *   - 2343 (圣武·虚极拓世): 技能效果时点按对手威怯回合数附龙威（绑自身，后手延迟 1 回合）
 *   - 2344 (耀武辉遗):     自爆消耗全部体力并消逝自身，仅为己方存活未消逝「英雄圣殿成员」附加「英雄之诫」
 *                         （全能力 +65、特性概率极化、全部并列最高异常抗性提至 100% 含 tertiary/byStatusId、失去全免抗性）
 *   - 2345 (鋭武铭戈):     英雄之耀 ≥3 时额外先制 +1（与 FREE_PP_SLOT 配合免 PP）
 *   - 2346 (乱武天傀):     英雄之耀 ≥3 时使用时解除自身异常状态（与 FREE_PP_SLOT 配合免 PP）
 *   - 2347 (烈武天征):     英雄之耀 ≥3 时使用时消除自身回合类效果（与 FREE_PP_SLOT 配合免 PP）
 *   - 2348 (乱武天傀):     自身体力高于对手时令对手威怯 3 回合
 */
import {
  RULE_CHANNELS,
  defineSpirit,
  registerSpiritPlugin,
  queryRuleAny,
  ensureTraitState,
  isPvpBattle,
  isApprox,
  getSelf,
  getFoe,
  getRound,
  effectiveMaxHpOf,
} from '../kernel/index.mjs';
import {
  applyOutgoingAmp,
  clearFoeStatUps,
} from '../effects/ops.mjs';
import { isOffFieldTargetBlocked } from '../effects/spec-op-handlers.mjs';
import { CHARACTERISTICS } from '../equipment/characteristics.mjs';
import {
  applyStatusResult,
  clearStatuses,
} from '../statuses.mjs';

const WUJI_ID = 4800;
const DILI_STATUS_ID = 31; // 砥砺 (client 37 -> engine 31)
const WUJI_FREE_PP_MOVES = new Set([29149, 29150, 38086]);

export const WUJI_2009_ASSUMPTION =
  '无极圣武（2009）：获得英雄之耀（叠加双攻差至防速与体力上限，登场挂武诛）；背包常驻双方登场 1 回合砥砺（成功获 3 回合亮节，失败挂 3 回合威怯 -60% 非真伤）；攻击无视能力提升、护盾与攻击免疫，重复使用攻击技能引爆并消除武诛（每回合 +20% 增伤 + 护盾增伤，破免挂 3 回合威怯；攻技被判无效仍触发使用级武诛结算）。';

/** 英雄圣殿成员 (effectDes 190，共 14 只) */
export const HERO_TEMPLE_IDS = new Set([
  2607, 2873, 3311, 2987, 3291, 3550, 3788, 3404, 3512, 3661, 3888, 4069, 4682, 4677,
]);

const HERO_TEMPLE_NAMES = new Set([
  '圣光灵王', '圣光灵皇', '圣光灵神', '重生之翼', '瀚宇星皇', '天启帝君',
  '混元天尊', '帝皇之钺', '帝皇之御', '天启星魂', '凌波清芙', '缥缈幽芙',
  '空洄星徒', '星辰万象·天启星魂',
]);

export function isHeroTempleMember(fighter) {
  if (!fighter) return false;
  return HERO_TEMPLE_IDS.has(fighter.monsterId) || HERO_TEMPLE_NAMES.has(fighter.name);
}

function hasWujiSoul(f) {
  return Boolean(
    f
    && f.monsterId === WUJI_ID
    && !f.vanished
    && (f.traits?.length > 0 || f.soul?.id === 'effectIcon:2009')
    && (f.soul?.id == null || f.soul.id === 'effectIcon:2009'),
  );
}

function hasWujiInSideBag(state, side) {
  if (!state || side < 0 || side > 1) return false;
  if (Array.isArray(state.teams?.[side])) {
    return state.teams[side].some((f) => hasWujiSoul(f));
  }
  return hasWujiSoul(state.fighters?.[side]);
}

function isWujiOnField(state) {
  return hasWujiSoul(state?.fighters?.[0]) || hasWujiSoul(state?.fighters?.[1]);
}

function hasInflictLe50Node(node) {
  if (!node || typeof node !== 'object') return false;
  if (Array.isArray(node)) return node.some(hasInflictLe50Node);
  if (node.op === 'inflict' && typeof node.chance === 'number' && node.chance > 0 && node.chance <= 50) return true;
  return hasInflictLe50Node(node.then) || hasInflictLe50Node(node.else) || hasInflictLe50Node(node.actions);
}

/**
 * 判定队友的「特性（通用特性 + 魂印）」是否含有概率不高于 50% 的异常状态附加效果：
 * - 通用特性：颤栗(8%)、静电(8%) 等主动/被动接触毒特性 → 含有 (-1)
 * - 魂印：含 <=50% 概率异常附加效果（转化/转移不计） → 含有 (-1)
 */
export function hasLowProbStatusTraitOrSoul(mate, data) {
  if (!mate) return false;
  const charId = typeof mate.characteristic === 'string' ? mate.characteristic : mate.characteristic?.id;
  const ch = charId ? CHARACTERISTICS[charId] : null;
  if (ch?.statusId && ch.chancePct > 0 && ch.chancePct <= 50) return true;
  if (hasInflictLe50Node(mate.traits)) return true;
  const soulText = mate.soul?.text
    || (mate.soul?.id && data?.soulCatalog?.definitions?.find?.((s) => s.id === mate.soul.id)?.text)
    || '';
  if (soulText) {
    for (const seg of soulText.split(/[；;。，,]/)) {
      if (/转化|转移|免疫|抗性|低于|不高于/.test(seg)) continue;
      if (/(?:^|[^\d])([1-4]?\d|50)%[^，。；;]*(?:令对手|使对手|触发|进入|附加)?(?:随机)?(?:异常|麻痹|害怕|疲惫|睡眠|冻伤|冰封|焚烬|烧伤|中毒|寄生|感染|束缚|石化|瘫痪|衰弱|诅咒|流血|失明|混乱|易伤|凝滞|臣服)/.test(seg)) {
        return true;
      }
    }
  }
  return false;
}

export function heroGloryLayers(f) {
  return Math.max(0, Math.min(5, f?.traitState?.['counter:heroGlory']?.n ?? 0));
}

export function wuzhuTurns(f) {
  return (f?.effects || []).find(
    (e) => !e.delay && (e.turns == null || e.turns > 0) && e.spec?.op === 'wuzhu',
  )?.turns ?? 0;
}

export function weiqieTurns(f) {
  return (f?.effects || []).find(
    (e) => !e.delay && (e.turns == null || e.turns > 0) && e.spec?.op === 'weiqie',
  )?.turns ?? 0;
}

export function grantWeiqie(target, turns, log) {
  if (!target || !(turns > 0)) return false;
  target.effects ??= [];
  const ex = target.effects.find((e) => e.spec?.op === 'weiqie');
  if (ex) {
    ex.turns = Math.max(ex.turns ?? 0, turns);
  } else {
    target.effects.push({
      id: 2009, kind: 'turn', turns, hits: null, shield: null, bind: 'target', origin: 'soul',
      spec: { op: 'weiqie' },
    });
  }
  log?.(`${target.name} 陷入 ${turns} 回合「威怯」（非真实伤害额外减少 60%）`);
  return true;
}

export function grantWuzhu(target, turns, log) {
  if (!target || !(turns > 0)) return false;
  target.effects ??= [];
  const ex = target.effects.find((e) => e.spec?.op === 'wuzhu');
  if (ex) {
    ex.turns = Math.max(ex.turns ?? 0, turns);
  } else {
    target.effects.push({
      id: 2009, kind: 'turn', turns, hits: null, shield: null, bind: 'target', origin: 'soul',
      spec: { op: 'wuzhu' },
    });
  }
  log?.(`${target.name} 被附加 ${turns} 回合「武诛」`);
  return true;
}

function initWujiHeroGlory(ctx) {
  const self = getSelf(ctx);
  if (!self) return;
  const st = ensureTraitState(self);
  if (st['counter:heroGlory']) return;
  const side = ctx.side ?? ctx.state?.fighters?.indexOf(self);
  const team = (side >= 0 && ctx.state?.teams?.[side]) ? ctx.state.teams[side] : [self];
  let layers = 3;
  if (team.length > 1) {
    // 官方口径：每有 1 个特性不含 <=50% 异常附加的其他精灵 +1 层，每有 1 个含有的 -1 层（最低 0，上限 5）
    let delta = 0;
    for (const m of team) {
      if (m === self) continue;
      delta += hasLowProbStatusTraitOrSoul(m, ctx.data ?? ctx.state?.data) ? -1 : 1;
    }
    layers = Math.max(0, Math.min(5, delta));
  }
  st['counter:heroGlory'] = { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: layers };
  // 英雄之耀：每层将双攻差值 15% 累加至除双攻外全能力值（含双防、速度与体力上限）
  const diff = Math.abs((self.stats?.atk ?? 0) - (self.stats?.spAtk ?? 0));
  const add = Math.floor(diff * 0.15 * layers);
  if (add > 0) {
    for (const k of ['def', 'spDef', 'spd']) self.stats[k] += add;
    self.maxHp += add;
    self.hp += add;
  }
  ctx.log?.(`${self.name} 获得 ${layers} 层「英雄之耀」（双防/速度/体力上限 +${add}）`);
}

/**
 * 英雄之诫抗性改写：将全部并列最高异常抗性（含 primary/secondary/tertiary 与 byStatusId）提至 100%，并失去全免抗性（otherPct = 0）。
 */
function applyHeroPreceptResistance(res) {
  if (!res) return;
  if (res.byStatusId && typeof res.byStatusId === 'object') {
    const entries = Object.entries(res.byStatusId).filter(([, v]) => Number.isFinite(Number(v)));
    if (entries.length > 0) {
      const maxVal = Math.max(...entries.map(([, v]) => Number(v)));
      if (maxVal > 0) {
        for (const [k, v] of entries) {
          if (Number(v) === maxVal) res.byStatusId[k] = 100;
        }
      }
    }
  }
  const slots = [];
  if (res.primary != null) slots.push({ key: 'primaryPct', pct: res.primaryPct ?? 55 });
  if (res.secondary != null) slots.push({ key: 'secondaryPct', pct: res.secondaryPct ?? 18 });
  if (res.tertiary != null && res.tertiaryPct != null) slots.push({ key: 'tertiaryPct', pct: res.tertiaryPct });
  if (slots.length > 0) {
    const maxPct = Math.max(...slots.map((s) => s.pct));
    if (maxPct > 0) {
      for (const s of slots) {
        if (s.pct === maxPct) res[s.key] = 100;
      }
    }
  }
  res.otherPct = 0;
}

function resolveWujiPostAttackWuzhu(self, foe, roundNum, { observed = false, ignoredAttackImmune = false, log = null } = {}) {
  if (!self || !foe || foe.hp <= 0) return false;
  const st = ensureTraitState(self);
  const det = st['wuji:detonateWuzhu']?.b === roundNum
    || (observed && wuzhuTurns(foe) > 0);
  if (det) {
    if (st['wuji:detonateWuzhu']) st['wuji:detonateWuzhu'].b = -1;
    foe.effects = (foe.effects || []).filter((e) => e.spec?.op !== 'wuzhu');
    if (ignoredAttackImmune) grantWeiqie(foe, 3, log);
    log?.(`${self.name} 引爆并消除了 ${foe.name} 的武诛`);
    return true;
  }
  const gl = heroGloryLayers(self);
  if (gl > 0) {
    grantWuzhu(foe, gl, log);
    return true;
  }
  return false;
}

export const wujishengwu4800 = defineSpirit({
  id: WUJI_ID,
  slug: 'wujishengwu',
  name: '无极圣武',
  soulId: 'effectIcon:2009',
  coreMoveIds: [38086, 29149, 29150, 38087, 38088, 38103, 29160, 38104],
  soulTextIncludes: ['英雄之耀', '武诛'],
  families: ['meta-wuji-2009'],
  assumptions: [WUJI_2009_ASSUMPTION],

  state: {
    turn: ['wuji:detonateWuzhu'],
  },

  rules: {
    // S3: 背包常驻双方登场后结算 1 回合「砥砺」（成功 3 回合亮节 / 失败 3 回合威怯）
    [RULE_CHANNELS.ON_ENTRY_POST_SOUL]: {
      priority: 50,
      fn: ({ state, entrySides, log, entryRand, traitBlocks, turnInfoFor, dihuangTaoBenchTarget }) => {
        if (!state || !isPvpBattle(state) || !Array.isArray(entrySides)) return false;
        const wujiIn0 = hasWujiInSideBag(state, 0);
        const wujiIn1 = hasWujiInSideBag(state, 1);
        if (!wujiIn0 && !wujiIn1) return false;
        if (!isWujiOnField(state) && isOffFieldTargetBlocked(state)) return false;

        let fired = false;
        for (const i of entrySides) {
          const f = state.fighters?.[i];
          const foe = state.fighters?.[1 - i];
          if (!f || f.hp <= 0) continue;
          let wujiCancelled = false;
          for (const wSide of [0, 1]) {
            const hasBagWuji = wSide === 0 ? wujiIn0 : wujiIn1;
            if (hasBagWuji && state.fighters?.[wSide]?.monsterId !== WUJI_ID) {
              if (queryRuleAny(RULE_CHANNELS.OFF_FIELD_INTERCEPT, { state, sourceSide: wSide, targetSide: i, log })) {
                wujiCancelled = true;
              }
            }
          }
          if (wujiCancelled) continue;
          dihuangTaoBenchTarget?.(state, i, WUJI_ID, log);
          const blockedByTrait = typeof traitBlocks === 'function'
            ? traitBlocks(f, foe, state, 'status', DILI_STATUS_ID, entryRand, turnInfoFor?.(state, f))
            : false;
          const res = blockedByTrait
            ? { processed: true, succeeded: false, reason: 'immune' }
            : applyStatusResult(f, DILI_STATUS_ID, 1, log ?? (() => {}), foe, entryRand);
          if (blockedByTrait) log?.(`${f.name} 魂印免疫异常，砥砺未生效`);
          if (res.succeeded) {
            f.effects ??= [];
            f.effects.push({
              id: 2009, kind: 'turn', turns: 3, hits: null, shield: null, bind: 'self', origin: 'soul',
              spec: { op: 'liangjie' },
            });
            log?.(`${f.name} 触发砥砺成功，获得 3 回合「亮节」`);
          } else {
            grantWeiqie(f, 3, log);
          }
          fired = true;
        }
        return fired;
      },
    },

    // SE#2345/2346/2347: 英雄之耀 >= 3 层时，29149/29150/38086 不受 PP 限制
    [RULE_CHANNELS.FREE_PP_SLOT]: {
      priority: 50,
      fn: ({ fighter, slot, state }) => {
        if (!fighter || !slot || (state && !isPvpBattle(state))) return false;
        return WUJI_FREE_PP_MOVES.has(slot.id) && heroGloryLayers(fighter) >= 3;
      },
    },

    // 武诛：对手为无极圣武时先制 -2
    [RULE_CHANNELS.PRIORITY_DELTA]: {
      priority: 40,
      fn: ({ fighter, foe, move }) => (
        move && foe?.monsterId === WUJI_ID && wuzhuTurns(fighter) > 0 ? -2 : 0
      ),
    },

    // S4: 攻击技能常驻无视对手能力提升（含先手权速度强化；属性技能不无视；武诛视强为弱仅作用于伤害防御项）
    [RULE_CHANNELS.STAGE_VIEW]: {
      priority: 50,
      fn: (view) => {
        const { viewer, move, state } = view;
        if (!viewer || !move || move.item || move.switch != null || !isPvpBattle(state)) return false;
        if (![1, 2].includes(Number(move.Category)) || !hasWujiSoul(viewer)) return false;
        view.ignoreFoeUp = true;
        return true;
      },
    },

    // S5 / S6 使用级补齐：攻击技能被不可穿盔/龙威判无效 (skillResult:[1])、未命中或失明时，仍结算挂武诛 / 消除武诛
    [RULE_CHANNELS.ON_SKILL_FAILED]: {
      priority: 110,
      fn: ({ self, target, move, state, ctx }) => {
        if (!isPvpBattle(state) || !hasWujiSoul(self)) return false;
        if (!move || ![1, 2].includes(Number(move.Category))) return false;
        if (!self || self.hp <= 0 || !target || target.hp <= 0) return false;
        const roundNum = state?.round ?? 0;
        const st = ensureTraitState(self);
        if (wuzhuTurns(target) > 0 || st['wuji:detonateWuzhu']?.b === roundNum) {
          if (st['wuji:detonateWuzhu']) st['wuji:detonateWuzhu'].b = -1;
          target.effects = (target.effects || []).filter((e) => e.spec?.op !== 'wuzhu');
          ctx?.log?.(`${self.name} 引爆并消除了 ${target.name} 的武诛`);
          return true;
        }
        const gl = heroGloryLayers(self);
        if (gl > 0) {
          grantWuzhu(target, gl, ctx?.log);
          return true;
        }
        return false;
      },
    },
  },

  timings: {
    onBattleStart(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
      initWujiHeroGlory(ctx);
      return true;
    },

    onEntry(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
      initWujiHeroGlory(ctx);
      const self = getSelf(ctx);
      const foe = getFoe(ctx);
      const gl = heroGloryLayers(self);
      if (gl > 0 && foe?.hp > 0) grantWuzhu(foe, gl, ctx.log);
      return true;
    },

    modifyOutgoing: {
      approx: true,
      fn(ctx) {
        if (!isPvpBattle(ctx)) return false;
        const self = getSelf(ctx);
        const foe = getFoe(ctx);
        if (!self || !foe) return false;
        // 攻击无视护盾、攻击免疫（无视能力提升同步在 STAGE_VIEW 处理）
        ctx.ignoreShield = true;
        ctx.ignoreAttackImmune = true;
        const wz = wuzhuTurns(foe);
        if (wz > 0) {
          // 1. 每回合武诛 +20% 常规加算增伤；4. 对手每 100 护盾/护罩 +10% 额外乘算增伤（上限 100%）
          applyOutgoingAmp(ctx, wz * 20, { extra: false });
          const shBonus = Math.min(100, Math.floor(((foe.shield ?? 0) + (foe.barrier ?? 0)) / 100) * 10);
          if (shBonus > 0) applyOutgoingAmp(ctx, shBonus, { extra: true });
          // 2. 视敌防御强化为弱化（仅作用于本次伤害防御项，不视速度强化为弱）
          ctx.invertFoeUp = true;
          // 3. 视己双攻弱化为敌防御弱化（叠加封顶 -6）
          const atkKey = Number(ctx.move?.Category) === 2 ? 'spAtk' : 'atk';
          const selfDown = Math.min(0, self.stages?.[atkKey] ?? 0);
          ctx.invertSelfDown = false;
          ctx.ignoreSelfDown = true;
          ctx.foeDefStageShift = selfDown;
          if (!isApprox(ctx)) {
            ensureTraitState(self)['wuji:detonateWuzhu'] = {
              k: 'mark', a: 1, p: 0, l: 0, b: getRound(ctx), e: 0,
            };
          }
        }
        return true;
      },
    },

    afterAttack(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
      const self = getSelf(ctx);
      const foe = getFoe(ctx);
      if (!self || !foe || foe.hp <= 0) return false;
      if (ctx.move && ![1, 2].includes(Number(ctx.move.Category))) return false;
      return resolveWujiPostAttackWuzhu(self, foe, getRound(ctx), {
        observed: Boolean(ctx.observed),
        ignoredAttackImmune: Boolean(ctx.ignoredAttackImmune),
        log: ctx.log,
      });
    },
  },

  sideEffects: {
    // 783 (神武天灵): {0} 回合内自身能力提升被消除或吸取时附加对手最大体力 1/{1} 百分比伤害 (boss 无效)
    783: {
      shape: 'tf',
      label: '被消强反击百分比伤害',
      skillEffect(c, a, h) {
        if ((c.state?.boss ?? 0) !== 0 || !c.self) return false;
        h.grantTurn(c.self, 783, a[0], { spec: { op: 'onStatUpClearedPink', frac: a[1] } });
        c.log?.(`${c.self.name} ${a[0]} 回合内能力提升被消除或吸取时附加对手 1/${a[1]} 百分比伤害`);
        return true;
      },
    },

    // 1955 (耀武辉遗): 恢复己方所有不在场精灵 {0} 点体力 (boss 无效)
    1955: {
      shape: 'n',
      label: '回复己方场下精灵体力',
      after(c, a) {
        if ((c.state?.boss ?? 0) !== 0 || !c.state?.teams) return false;
        const side = c.side ?? c.state.fighters?.indexOf(c.self) ?? -1;
        const act = c.state.active?.[side];
        if (side < 0) return false;
        let count = 0;
        for (let k = 0; k < c.state.teams[side].length; k++) {
          const m = c.state.teams[side][k];
          if (k !== act && m && m.hp > 0 && !m.vanished) {
            const cap = effectiveMaxHpOf(m);
            m.hp = Math.min(cap, m.hp + a[0]);
            count++;
          }
        }
        if (count > 0) c.log?.(`${c.self.name} 为己方 ${count} 只场下精灵各恢复 ${a[0]} 点体力`);
        return count > 0;
      },
    },

    // 2195 (鋭武铭戈): 消除对手回合类效果；消除成功则对手下 {0} 回合先制 -{1}（绑对手，boss 无效）
    2195: {
      shape: 'tn',
      label: '断回合减对手先制',
      skillEffect(c, a, h) {
        if ((c.state?.boss ?? 0) !== 0 || !c.target) return false;
        if (c.clearRound(c.target).cleared > 0) {
          h.delayedAura(c, 2195, a[0], { op: 'priority', a: -a[1] }, c.target);
          c.log?.(`${c.self.name} 断回合成功，${c.target.name} 下 ${a[0]} 回合先制 -${a[1]}`);
          return true;
        }
        return false;
      },
    },

    // 2237 (振武扶危): 自身为最后一只存活精灵时，对方每多存活 1 只威力提升 {0} 点 (boss 无效)
    2237: {
      shape: 'n',
      label: '末位存活差变威力',
      power(c, a) {
        if ((c.state?.boss ?? 0) !== 0) return false;
        const selfAlive = c.self?.teamAlive ?? 1;
        const foeAlive = c.target?.teamAlive ?? 1;
        if (selfAlive === 1 && foeAlive > selfAlive) {
          c.power += (foeAlive - selfAlive) * a[0];
          return true;
        }
        return false;
      },
    },

    // 2252 (圣武·虚极拓世): 击败对手后自身免疫下 {0} 次受到的异常状态（不可传承次免，绑自身，boss 无效）
    2252: {
      shape: 'n',
      label: '击败获不可传承次免',
      after(c, a, h) {
        if ((c.state?.boss ?? 0) !== 0 || !c.self || !c.target) return false;
        if (c.targetHpBefore > 0 && c.target.hp <= 0 && a[0] > 0) {
          h.grantTurn(c.self, 2252, null, { spec: { op: 'immuneStatusCharges', left: a[0] } });
          c.log?.(`${c.self.name} 击败对手，免疫下 ${a[0]} 次受到的异常状态`);
          return true;
        }
        return false;
      },
    },

    // 2274 (乱武天傀): 恢复自身全部 PP 值，每恢复 1 点吸取对手 {0} 点固定体力 (boss 无效)
    2274: {
      shape: 'n',
      label: '回满PP并按点吸固伤',
      after(c, a, h) {
        if ((c.state?.boss ?? 0) !== 0 || !c.self) return false;
        let restored = 0;
        for (const slot of c.self.moves || []) {
          const cap = slot.maxPp ?? 5;
          if (cap > slot.pp) {
            restored += cap - slot.pp;
            slot.pp = cap;
          }
        }
        if (restored > 0 && c.target?.hp > 0) {
          const { removed, gained } = h.skillDrain(c, c.target, restored * a[0], 'fixed');
          c.log?.(`${c.self.name} 恢复全部 ${restored} 点 PP，吸取 ${removed} 体力（恢复 ${gained}）`);
        }
        return restored > 0;
      },
    },

    // 2342 (鋭武铭戈): 消除对手能力提升状态，每消除 {0} 级附加 {1} 点固定伤害 (boss 无效)
    2342: {
      shape: 'nn',
      label: '消强按级固伤',
      skillEffect(c, a, h) {
        if ((c.state?.boss ?? 0) !== 0 || !c.target) return false;
        const res = clearFoeStatUps(c, c.target);
        if (!res.changed || !(res.totalStages > 0)) return false;
        const dmg = Math.floor(res.totalStages / Math.max(1, a[0])) * a[1];
        if (dmg > 0 && c.target.hp > 0) {
          const dealt = h.hurt(c, c.target, { fixed: dmg }, 'fixed');
          c.log?.(`${c.self.name} 消除 ${res.totalStages} 级强化，附加 ${dealt} 点固定伤害`);
        }
        return true;
      },
    },

    // 2343 (圣武·虚极拓世): 对手每处于 1 回合威怯，1 回合内令对手所有技能无效（绑自身，后手延迟 1 回合，boss 无效）
    2343: {
      shape: '',
      label: '按威怯回合附龙威',
      skillEffect(c, _a, h) {
        if ((c.state?.boss ?? 0) !== 0 || !c.self || !c.target || c.target.hp <= 0) return false;
        const wt = weiqieTurns(c.target);
        if (wt <= 0) return false;
        const delay = c.movedFirst === false ? 1 : 0;
        h.grantTurn(c.self, 2343, wt, { delay, spec: { op: 'blockAttack', actsOn: 'foe', chance: 100 } });
        h.grantTurn(c.self, 2343, wt, { delay, spec: { op: 'blockStatus', actsOn: 'foe', chance: 100 } });
        c.log?.(`${c.target.name} 因 ${wt} 回合威怯，${wt} 回合内所有技能无效`);
        return true;
      },
    },

    // 2344 (耀武辉遗): 自爆消逝自身，仅为己方存活未消逝英雄圣殿成员附加「英雄之诫」 (boss 无效)
    2344: {
      shape: '',
      label: '自爆消逝附英雄之诫',
      after(c) {
        if ((c.state?.boss ?? 0) !== 0 || !c.self || c.self.hp <= 0) return false;
        const side = c.side ?? c.state?.fighters?.indexOf(c.self) ?? -1;
        if (side >= 0 && Array.isArray(c.state?.teams?.[side])) {
          let blessed = 0;
          for (const mate of c.state.teams[side]) {
            if (!mate || mate === c.self || mate.hp <= 0 || mate.vanished) continue;
            if (!isHeroTempleMember(mate)) continue;
            for (const k of ['atk', 'def', 'spAtk', 'spDef', 'spd']) mate.stats[k] += 65;
            mate.maxHp += 65;
            mate.hp += 65;
            ensureTraitState(mate)['wuji:heroPrecept'] = { k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0 };
            applyHeroPreceptResistance(mate.resistance);
            blessed++;
          }
          c.log?.(
            blessed > 0
              ? `${c.self.name} 耀武辉遗消逝，为己方 ${blessed} 名英雄圣殿成员附加「英雄之诫」（全能力+65、特性概率极化、全部最高异常抗性100%、失去全免抗性）`
              : `${c.self.name} 耀武辉遗消逝`,
          );
        }
        c.self.vanished = true;
        c.damage(c.self, c.self.hp, { channel: 'recoil', source: c.self });
        return true;
      },
    },

    // 2345 (鋭武铭戈): 英雄之耀 >= 3 时额外先制 +1 (boss 无效)
    2345: {
      shape: '',
      label: '英雄之耀额外先制+1',
      priority(c) {
        if ((c.state?.boss ?? 0) !== 0) return false;
        if (heroGloryLayers(c.self) >= 3) {
          c.priorityAdd += 1;
          return true;
        }
        return false;
      },
    },

    // 2346 (乱武天傀): 英雄之耀 >= 3 时使用时解除自身异常状态 (boss 无效)
    2346: {
      shape: '',
      label: '英雄之耀使用时解控',
      onUse(c) {
        if ((c.state?.boss ?? 0) !== 0) return false;
        if (heroGloryLayers(c.self) >= 3 && c.self.statuses?.length) {
          clearStatuses(c.self, c);
          c.log?.(`${c.self.name} 英雄之耀≥3，使用时解除自身异常状态`);
          return true;
        }
        return false;
      },
    },

    // 2347 (烈武天征): 英雄之耀 >= 3 时使用时消除自身回合类效果 (boss 无效)
    2347: {
      shape: '',
      label: '英雄之耀使用时清自身回合类',
      onUse(c) {
        if ((c.state?.boss ?? 0) !== 0) return false;
        if (heroGloryLayers(c.self) >= 3) {
          c.clearRound(c.self);
          c.log?.(`${c.self.name} 英雄之耀≥3，使用时消除自身回合类效果`);
          return true;
        }
        return false;
      },
    },

    // 2348 (乱武天傀): 自身体力高于对手时令对手威怯 3 回合 (boss 无效)
    2348: {
      shape: '',
      label: '高体附加威怯',
      after(c) {
        if ((c.state?.boss ?? 0) !== 0 || !c.self || !c.target || c.target.hp <= 0) return false;
        if (c.self.hp > c.target.hp) {
          return grantWeiqie(c.target, 3, c.log);
        }
        return false;
      },
    },
  },
});

registerSpiritPlugin(wujishengwu4800);
