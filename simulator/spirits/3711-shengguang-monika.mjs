/**
 * #3711 圣光莫妮卡(觉) (effectIcon:2072) — Single-file autonomous spirit plugin.
 *
 * - 魂印（全部 boss 有效，`effectIcon:2072` / `effectDes:487` 宁界之律 / `effectDes:488` 琼华之庇 / `effectDes:489` 最优系别）：
 *   1. 出战时：自身获得 4 道「宁界之律」（上限 5，达 5 道锁层不再变化；`<5` 道下场清除），
 *      并消耗自身对应槽位全部 PP 为己方上只在场存活队友恢复 0-PP 技能全部 PP，触发成功为其附加 1 道「琼华之庇」（上限 4）。
 *   2. 宁界之律（每道）：
 *      - 25% 概率免疫异常状态（4 道 100%，`RULE_CHANNELS.BLOCKS_STATUS`）；
 *      - 受到的攻击伤害减少 8%（通用加算减伤，`modifyIncoming`）；
 *      - 攻击技能先制 +1（`priority`）；
 *      - 25% 概率免疫对手非同系攻击技能（含双属性父系别；Phase 9 `RULE_CHANNELS.IMMUNE_ATTACK_DAMAGE`，可被穿盔/挡伤失效穿透，不被无视减伤或火土之烈岩软化）；
 *      - 选择使用技能不受 PP 限制（`RULE_CHANNELS.FREE_PP_SLOT`）；
 *      - 达 5 道时锁层（下场保留且魂印/技能不消耗），己方在场受击按最优系别（`RULE_CHANNELS.EFFECTIVE_TYPE_MULTIPLIER`），己方场下免扣血扣 PP（`RULE_CHANNELS.BENCH_PROTECT_TEAM`）。
 *   3. 回合结束时：拥有宁界之律且对手当回合未选择技能（切宠/用药/无技可出）→ 消耗 1 层（5 层不耗）令对手沉默 2 回合；
 *      未触发 → 2 回合内自身攻击时取对手与对方上只在场精灵最优系别（5 层时上述回合数 +1）。
 *   4. 琼华之庇（挂队友，上限 4 层）：
 *      - 清 PP 时每道保留 1 点并令对手至下回合末先制失效（`ops.mjs` `clearMoveSlotsPp`）；
 *      - 每有 1 个 0-PP 技能：造成攻击伤害额外 +8%（至多 40%，`RULE_CHANNELS.AMP_EXTRA_MULTIPLIER`），
 *        受到攻击伤害额外 -4%（至多 20%，`RULE_CHANNELS.INCOMING_ATTACK_EXTRA_MUL`，对齐客户端 `effectDes:488`）。
 * - 专属核心技能 SideEffects（15 项；共享 SE `738/1047/2430` 与通用 `720/1152` 保留在共享模块）：
 *   - 736  (万籁悦性):     消强成功则 {0} 回合内封属（经 `clearFoeStatUps`；消强 boss 有效、封属 boss 无效）
 *   - 1383 (清溦芳华):     全属性 +{0}，处于自然祝福状态翻倍（boss 有效）
 *   - 1384 (清溦芳华):     获得 {0} 层自然祝福（boss 有效）
 *   - 1385 (王·落叶知秋):   耗尽自然祝福，每层随机令对手 1 技能 PP 归零
 *   - 1386 (王·再见桃花源): 当回合击败对手则回合结束时损失 {0} 层自然祝福（boss 有效，回合末结算）
 *   - 1485 (万籁悦性):     对手处于强化则命中后 {0}% 睡眠，未触发则 {2}% 空定
 *   - 1558 (繁嚣此寂):     下 {0} 回合致命一击通用加算增伤 +{1}%
 *   - 1909 (王·鸾歌余音):   体力重置为最大体力 {0}%；若当前高于 {1}% 则回合结束后额外触发一次
 *   - 2380 (繁嚣此寂):     下 {0} 次致命一击视为命中并强制执行命中效果
 *   - 2425 (王·圣语空心):   攻击伤害额外提升 {0}%（乘算 `AMP_EXTRA`），双方每 {1} 个 PP ≤{2} 技能再 +{3}%
 *   - 2426 (王·圣语空心):   击败对手耗半宁界（5 层不耗），按剩余层数令对方场地 n 回合无法造伤与附异常
 *   - 2427 (王·鸾歌余音):   耗半宁界（5 层不耗且按剩余 5 道计回合），令对手剩余层数回合属性技能失效
 *   - 2428 (繁嚣此寂):     宁界之律低于己方琼华之庇总层数时，获得等量宁界之律（上限 5）
 *   - 2429 (万籁悦性):     对手仍处于回合类效果时，令对手 {0} 项技能 PP 归零
 *   - 2432 (王·圣语空心):   每次造成红伤记账，己方下只精灵出战时按次独立随机恢复 1 点 PP（`RULE_CHANNELS.ON_FIGHTER_ENTER`）
 */
import {
  RULE_CHANNELS,
  defineSpirit,
  registerSpiritPlugin,
  ensureTraitState,
  ensureSideStateObj,
  isApprox,
  getSelf,
  getFoe,
  getRound,
  effectiveMaxHpOf,
  hasStatUp,
} from '../kernel/index.mjs';
import {
  applyOutgoingAmp,
  clearFoeStatUps,
  clearMoveSlotsPp,
  isBenchActive,
  typeComponents,
} from '../effects/ops.mjs';
import { putStatus, rollStatusChance } from '../effects/conditional-status.mjs';
import { engineStatusFromClient } from '../statuses.mjs';

const MONICA_ID = 3711;
const eng = (idx) => engineStatusFromClient(idx);

export const MONICA_2072_ASSUMPTION =
  '圣光莫妮卡（2072 觉醒）：出战获得 4 道宁界之律（每道 25% 免控与免非同系攻击、受攻加算减伤 8%、攻击先制+1，且无视 PP 限制选技；5 道锁层且下场保留，己方在场按最优系别、场下免扣血扣 PP），并替上只存活精灵补满 0-PP 技能挂琼华之庇（清 PP 保 1/层并锁对手先制至下回合末，每 0-PP 技增攻伤 8%、减受攻伤 4%）。';

function nextStateRandom(state, fallbackRand) {
  if (typeof fallbackRand === 'function') return fallbackRand();
  if (state && typeof state.rng === 'number') {
    state.rng = (state.rng + 0x6D2B79F5) >>> 0;
    let t = state.rng;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  return Math.random();
}

function safeStatusCtx(c) {
  if (typeof c?.log === 'function' && typeof c?.random === 'function') return c;
  return {
    ...c,
    log: typeof c?.log === 'function' ? c.log : () => {},
    random: typeof c?.random === 'function' ? c.random : () => nextStateRandom(c?.state),
  };
}

function parentTypeIds(typeId, types) {
  if (typeId == null || !Array.isArray(types)) return [];
  const comps = typeComponents(typeId, types);
  if (comps.length <= 1) return [typeId];
  const ids = [typeId];
  for (const en of comps) {
    const single = types.find((t) => Array.isArray(t.en) && t.en.length === 1 && t.en[0] === en);
    if (single && !ids.includes(single.id)) ids.push(single.id);
  }
  return ids;
}

export function ningjieLayers(f) {
  return Math.max(0, Math.min(5, f?.traitState?.['counter:ningjie']?.n ?? 0));
}

export function qionghuaLayers(f) {
  return Math.max(0, Math.min(4, f?.traitState?.['counter:qionghua']?.n ?? 0));
}

/** True when `side` has an alive, non-vanished fighter with 5 layers of 宁界之律 (effectDes:487). */
export function hasSideNingjie5(state, side) {
  if (!state || side == null || side < 0 || side > 1) return false;
  const list = Array.isArray(state.teams?.[side]) ? state.teams[side] : [state.fighters?.[side]];
  return list.some((m) => isBenchActive(m) && ningjieLayers(m) >= 5);
}

/** 圣光莫妮卡 琼华之庇 (effectDes:488): 每有 1 个 0-PP 技能，造成攻击伤害额外 +8%（至多 40%）。 */
export function qionghuaOutgoingMul(fighter) {
  if (qionghuaLayers(fighter) <= 0) return 1;
  const zeros = (fighter?.moves || []).filter((m) => (m.pp ?? 0) === 0).length;
  return zeros > 0 ? 1 + Math.min(5, zeros) * 0.08 : 1;
}

/** 圣光莫妮卡 琼华之庇 (effectDes:488): 每有 1 个 0-PP 技能，受到攻击伤害额外减少 4%（至多 20%）。 */
export function qionghuaIncomingMul(fighter) {
  if (qionghuaLayers(fighter) <= 0) return 1;
  const zeros = (fighter?.moves || []).filter((m) => (m.pp ?? 0) === 0).length;
  return zeros > 0 ? 1 - Math.min(5, zeros) * 0.04 : 1;
}

/** 圣光莫妮卡 最优系别 (effectDes:487 / 489)：攻方取最高、守方 5 道宁界取最低，双方冲突时按当前系别计算。 */
export function applyNingjieOptimalEffectiveness(
  baseFactor,
  effectiveMoveType,
  self,
  target,
  side,
  state,
  data,
  strike,
  strikeEffectivenessFn,
) {
  const atkHasAura = Boolean(
    self?.effects?.some((e) => !e.delay && (e.turns == null || e.turns > 0) && e.spec?.op === 'ningjieOptimalType'),
  );
  const atkOptimal = atkHasAura;
  const defOptimal = hasSideNingjie5(state, 1 - side);
  if (!atkOptimal && !defOptimal) return baseFactor;
  if (atkOptimal && defOptimal) return baseFactor;
  const types = data?.types;
  if (atkOptimal) {
    let best = baseFactor;
    const candidates = [...parentTypeIds(target?.type, types)];
    const lastSlot = state?.sideState?.[1 - side]?.lastOutSlot;
    const lastFoe = lastSlot != null ? state?.teams?.[1 - side]?.[lastSlot] : null;
    if (lastFoe) {
      for (const tid of parentTypeIds(lastFoe.type, types)) {
        if (!candidates.includes(tid)) candidates.push(tid);
      }
    }
    for (const tid of candidates) {
      const alt = strikeEffectivenessFn(strike, effectiveMoveType, tid, data);
      if (alt > best) best = alt;
    }
    return best;
  }
  let lowest = baseFactor;
  for (const tid of parentTypeIds(target?.type, types)) {
    const alt = strikeEffectivenessFn(strike, effectiveMoveType, tid, data);
    if (alt < lowest) lowest = alt;
  }
  return lowest;
}

export const monica3711 = defineSpirit({
  id: MONICA_ID,
  slug: 'shengguang-monika',
  name: '圣光莫妮卡',
  soulId: 'effectIcon:2072',
  coreMoveIds: [38319, 38318, 29299, 38317, 26358, 25442, 32519, 32517, 26359, 32518],
  soulTextIncludes: ['宁界之律', '琼华之庇'],
  families: ['meta-monica-2072'],
  assumptions: [MONICA_2072_ASSUMPTION],

  state: {
    // 宁界之律 < 5 道下场消失；达到 5 道后锁层，下场保留
    onLeave(f) {
      if (f?.traitState && (f.traitState['counter:ningjie']?.n ?? 0) < 5) {
        delete f.traitState['counter:ningjie'];
      }
    },
  },

  rules: {
    [RULE_CHANNELS.GRANT_PRIMARY_MARK]: {
      priority: 50,
      fn: ({ fighter, log }) => {
        if (!fighter || fighter.monsterId !== 3711) return false;
        const ts = fighter.traitState ?? (fighter.traitState = {});
        const rec = ts['counter:ningjie'] ?? { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0 };
        const before = rec.n ?? 0;
        rec.n = Math.min(5, before + 1);
        ts['counter:ningjie'] = rec;
        if (rec.n > before) log?.(`${fighter.name} 获得 1 层「宁界之律」（当前 ${rec.n}/5）`);
        return rec.n > before;
      },
    },

    // S2-1: 宁界之律每道 25% 免控（4 道 100%，boss 有效）
    [RULE_CHANNELS.BLOCKS_STATUS]: {
      priority: 20,
      fn: ({ fighter, random, log }) => {
        const layers = ningjieLayers(fighter);
        if (layers <= 0) return false;
        const chance = Math.min(100, layers * 25);
        if (chance >= 100 || (typeof random === 'function' && random() * 100 < chance)) {
          log?.(`${fighter.name} 宁界之律（${layers} 道）免疫了本次异常状态`);
          return true;
        }
        return false;
      },
    },

    // S5-2: 琼华之庇每有 1 个 0-PP 技能，造成攻击伤害额外 +8%（至多 40%）
    [RULE_CHANNELS.AMP_EXTRA_MULTIPLIER]: {
      priority: 10,
      fn: ({ attacker }) => qionghuaOutgoingMul(attacker),
    },

    // S5-2: 琼华之庇每有 1 个 0-PP 技能，受到攻击伤害额外 -4%（至多 20%，修正原 8% 偏差）
    [RULE_CHANNELS.INCOMING_ATTACK_EXTRA_MUL]: {
      priority: 10,
      fn: ({ target }) => qionghuaIncomingMul(target),
    },

    // S2-3 / S4: 最优系别克制系数（仅在任一方生效时覆盖，未触发返回 undefined 交由其他规则处理）
    [RULE_CHANNELS.EFFECTIVE_TYPE_MULTIPLIER]: {
      priority: 20,
      fn: ({ baseFactor, effectiveMoveType, self, target, side, state, data, strike, strikeEffectiveness }) => {
        const atkOptimal = Boolean(
          self?.effects?.some((e) => !e.delay && (e.turns == null || e.turns > 0) && e.spec?.op === 'ningjieOptimalType'),
        );
        const defOptimal = hasSideNingjie5(state, 1 - side);
        if (!atkOptimal && !defOptimal) return undefined;
        return applyNingjieOptimalEffectiveness(
          baseFactor, effectiveMoveType, self, target, side, state, data, strike, strikeEffectiveness,
        );
      },
    },

    // S2-3: 宁界 5 道保护己方场下体力与 PP（存活且未消逝）
    [RULE_CHANNELS.BENCH_PROTECT_TEAM]: {
      priority: 20,
      fn: ({ state, side }) => hasSideNingjie5(state, side),
    },

    // S3: 持有宁界之律时选择使用技能不受 PP 限制
    [RULE_CHANNELS.FREE_PP_SLOT]: {
      priority: 20,
      fn: ({ fighter }) => ningjieLayers(fighter) > 0,
    },

    // S2-2: 宁界之律每道 25% 免疫对手非同系攻击技能（Phase 9 BLOCK：可穿盔/挡伤失效穿透，不被无视减伤/火土之烈岩穿透软化）
    [RULE_CHANNELS.IMMUNE_ATTACK_DAMAGE]: {
      priority: 20,
      fn: ({ target, attacker, move, state, log, random }) => {
        const n = ningjieLayers(target);
        if (n <= 0 || !attacker || move?.Type == null || attacker.type == null) return false;
        if (move.Category != null && ![1, 2].includes(Number(move.Category))) return false;
        if (Number(move.Type) === Number(attacker.type)) return false;
        const chance = Math.min(100, n * 25);
        if (chance >= 100 || nextStateRandom(state, random) * 100 < chance) {
          log?.(`${target.name} 宁界之律（${n} 道）免疫了非同系攻击`);
          return true;
        }
        return false;
      },
    },

    // M1-3: 王·圣语空心 SE#2432 队友出战按次独立随机恢复 1 点 PP（避免多次红伤集中溢入单槽）
    [RULE_CHANNELS.ON_FIGHTER_ENTER]: {
      priority: 50,
      fn: ({ state, side, fighter, log }) => {
        if (!state || !fighter || fighter.hp <= 0 || side == null || side < 0 || side > 1) return false;
        const ss = state.sideState?.[side];
        const grants = ss?.monica2432PpGrants ?? 0;
        if (!(grants > 0)) return false;
        ss.monica2432PpGrants = 0;
        let restored = 0;
        for (let g = 0; g < grants; g++) {
          const avail = (fighter.moves || []).filter((m) => (m.maxPp ?? 0) > (m.pp ?? 0));
          if (!avail.length) break;
          const slot = avail[Math.floor(nextStateRandom(state) * avail.length)];
          slot.pp = Math.min(slot.maxPp, (slot.pp ?? 0) + 1);
          restored += 1;
        }
        if (restored > 0) {
          log?.(`${fighter.name} 出战触发王·圣语空心支援，随机恢复 ${restored} 点 PP`);
        }
        return restored > 0;
      },
    },

    // M7-3: SE#1386 当回合击败对手则回合结束时损失自然祝福
    [RULE_CHANNELS.ON_ROUND_LIFECYCLE]: {
      priority: 50,
      fn: ({ phase, state, fs, round, log }) => {
        if (phase !== 'postRound' || !Array.isArray(fs)) return;
        const curRound = round ?? state?.round ?? 0;
        for (const f of fs) {
          const pending = f?.traitState?.['monica:se1386Loss'];
          if (!pending || pending.a !== 1) continue;
          if (pending.b === curRound && f.hp > 0) {
            const nat = f.traitState['counter:natBless'];
            if (nat && nat.n > 0) {
              const loss = Math.max(0, Number(pending.n) || 0);
              nat.n = Math.max(0, nat.n - loss);
              log?.(`${f.name} 回合结束损失 ${loss} 层自然祝福（剩余 ${nat.n} 层）`);
            }
          }
          delete f.traitState['monica:se1386Loss'];
        }
      },
    },
  },

  timings: {
    onEntry(ctx) {
      if (isApprox(ctx)) return false;
      const self = getSelf(ctx);
      if (!self) return false;
      const st = ensureTraitState(self);
      const rec = st['counter:ningjie'] ?? { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0 };
      if (rec.n < 5) rec.n = Math.min(5, rec.n + 4);
      st['counter:ningjie'] = rec;
      ctx.log?.(`${self.name} 出战获得 4 道宁界之律（当前 ${rec.n} 道）`);

      // 若己方上只在场存活精灵有 0-PP 技能，消耗自身对应位置全部 PP 为其补满并挂 1 道琼华之庇
      const side = ctx.side ?? ctx.state?.fighters?.indexOf(self) ?? -1;
      const lastSlot = side >= 0 ? ctx.state?.sideState?.[side]?.lastOutSlot : null;
      const prevMate = lastSlot != null ? ctx.state?.teams?.[side]?.[lastSlot] : null;
      if (prevMate && prevMate !== self && isBenchActive(prevMate)) {
        let restoredAny = false;
        const limit = Math.min(prevMate.moves?.length ?? 0, self.moves?.length ?? 0);
        for (let m = 0; m < limit; m++) {
          if (prevMate.moves[m].pp === 0 && (prevMate.moves[m].maxPp ?? 0) > 0) {
            prevMate.moves[m].pp = prevMate.moves[m].maxPp;
            self.moves[m].pp = 0;
            restoredAny = true;
          }
        }
        if (restoredAny) {
          const pSt = ensureTraitState(prevMate);
          const qh = pSt['counter:qionghua'] ?? { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0 };
          qh.n = Math.min(4, qh.n + 1);
          pSt['counter:qionghua'] = qh;
          ctx.log?.(`${self.name} 为 ${prevMate.name} 恢复 0-PP 技能并附加 1 道琼华之庇`);
        }
      }
      return true;
    },

    priority: {
      approx: true,
      fn(ctx) {
        const self = getSelf(ctx);
        const n = ningjieLayers(self);
        if (n > 0 && ctx.move && [1, 2].includes(Number(ctx.move.Category))) {
          ctx.priorityAdd = (ctx.priorityAdd ?? 0) + n;
          return true;
        }
        return false;
      },
    },

    modifyIncoming: {
      approx: true,
      fn(ctx) {
        const n = ningjieLayers(getSelf(ctx));
        if (n <= 0) return false;
        // S2-1: 每道受到的攻击伤害减少 8%（加算通用减伤）；非同系攻击免疫已迁至 Phase 9 IMMUNE_ATTACK_DAMAGE
        ctx.reduceAddPct = (ctx.reduceAddPct ?? 0) + n * 8;
        return true;
      },
    },

    turnEnd(ctx) {
      if (isApprox(ctx)) return false;
      const self = getSelf(ctx);
      const foe = getFoe(ctx);
      if (!self || self.hp <= 0) return false;
      const n = ningjieLayers(self);
      if (n <= 0) return false;
      const bonus = n >= 5 ? 1 : 0;
      const foeMove = ctx.foeMove;
      if ((!foeMove || foeMove.item || foeMove.switch != null) && foe?.hp > 0) {
        if (n < 5 && self.traitState?.['counter:ningjie']) {
          self.traitState['counter:ningjie'].n = Math.max(0, n - 1);
        }
        const sc = safeStatusCtx({ ...ctx, self, target: foe });
        const inflicted = ctx.observed
          ? Boolean(ctx.observedStatusSucceeded?.(foe, 25))
          : putStatus(sc, 'foe', 25, 2 + bonus);
        if (inflicted) return true;
        self.effects ??= [];
        self.effects.push({
          id: 2072,
          kind: 'turn',
          turns: 2 + bonus,
          hits: null,
          shield: null,
          bind: 'self',
          origin: 'soul',
          spec: { op: 'ningjieOptimalType' },
        });
        ctx.log?.(`${self.name} 沉默未触发，${2 + bonus} 回合内攻击按最优系别计算克制系数`);
      }
      return true;
    },
  },

  sideEffects: {
    // 736 (万籁悦性): 消除对手能力提升，消除成功则 {0} 回合内令对手属性技能无效（消强 boss 有效、封属 boss 无效）
    736: {
      shape: 't',
      label: '消强成功封属',
      skillEffect(c, a, h) {
        if (!c.target || c.target.hp <= 0) return false;
        if (clearFoeStatUps(c, c.target).changed) {
          c.log?.(`${c.target.name} 的能力提升被清除`);
          if ((c.state?.boss ?? 0) === 0) {
            h.grantTurn(c.self, 736, a[0], { spec: { op: 'blockStatus', actsOn: 'foe', chance: 100 } });
            c.log?.(`${c.self.name} 消强成功，${a[0]} 回合内令 ${c.target.name} 属性技能无效`);
          }
          return true;
        }
        return false;
      },
    },

    // 1383 (清溦芳华): 全属性 +{0}，处于自然祝福状态则翻倍（boss 有效）
    1383: {
      shape: 'd',
      label: '自然祝福翻倍强化',
      skillEffect(c, a, h) {
        if (!c.self || c.self.hp <= 0) return false;
        const layers = c.self.traitState?.['counter:natBless']?.n ?? 0;
        return h.buffAll(c, layers > 0 ? a[0] * 2 : a[0], c.self);
      },
    },

    // 1384 (清溦芳华): 获得 {0} 层自然祝福（boss 有效）
    1384: {
      shape: 'n',
      label: '获得自然祝福',
      skillEffect(c, a) {
        if (!c.self || c.self.hp <= 0) return false;
        const st = ensureTraitState(c.self);
        const rec = st['counter:natBless'] ?? { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0 };
        rec.n += a[0];
        st['counter:natBless'] = rec;
        c.log?.(`${c.self.name} 获得 ${a[0]} 层自然祝福（当前 ${rec.n} 层）`);
        return true;
      },
    },

    // 1385 (王·落叶知秋): 消耗自身所有自然祝福，每层随机令对手 1 个技能 PP 归零（boss 无效）
    1385: {
      shape: '',
      label: '耗自然祝福清对手PP',
      skillEffect(c, _a, h) {
        if ((c.state?.boss ?? 0) !== 0 || !c.self || !c.target || c.target.hp <= 0) return false;
        const rec = c.self.traitState?.['counter:natBless'];
        const n = rec?.n ?? 0;
        if (n <= 0) return false;
        rec.n = 0;
        const avail = (c.target.moves || []).filter((m) => m.pp > 0);
        const picked = h.pickSome(avail, n, c.random);
        const changed = clearMoveSlotsPp(c.target, picked, c);
        c.log?.(`${c.self.name} 消耗 ${n} 层自然祝福，令 ${c.target.name} ${changed ? picked.length : 0} 个技能 PP 归零`);
        return true;
      },
    },

    // 1386 (王·再见桃花源): 当回合击败对手则回合结束时损失 {0} 层自然祝福（boss 有效，回合末结算）
    1386: {
      shape: 'n',
      label: '击败回合末损自然祝福',
      after(c, a) {
        if (!c.self || c.self.hp <= 0) return false;
        if (c.targetHpBefore > 0 && c.target.hp <= 0) {
          const st = ensureTraitState(c.self);
          const prev = st['monica:se1386Loss'];
          const round = getRound(c);
          const add = Math.max(0, Number(a[0]) || 0);
          st['monica:se1386Loss'] = {
            k: 'mark',
            a: 1,
            p: 0,
            l: 0,
            b: round,
            e: 0,
            n: (prev?.a === 1 && prev.b === round ? prev.n : 0) + add,
          };
          return true;
        }
        return false;
      },
    },

    // 1485 (万籁悦性): 对手处于强化状态则命中后 {0}% {1}(睡眠)，未触发则 {2}% {3}(空定)（boss 无效）
    1485: {
      shape: 'cDcD',
      label: '敌强追睡否则空定',
      after(c, a) {
        if ((c.state?.boss ?? 0) !== 0 || !c.target || c.target.hp <= 0) return false;
        if (!hasStatUp(c.target)) return false;
        const sc = safeStatusCtx(c);
        const s1 = eng(a[1]);
        if (s1 != null && rollStatusChance(sc, a[0], { statusId: s1 }) && putStatus(sc, 'foe', s1, null)) {
          return true;
        }
        const s2 = eng(a[3]);
        if (s2 != null && rollStatusChance(sc, a[2], { statusId: s2 })) {
          return putStatus(sc, 'foe', s2, null);
        }
        return false;
      },
    },

    // 1558 (繁嚣此寂): 下 {0} 回合致命一击造成的攻击伤害通用加算提升 {1}%（boss 无效）
    1558: {
      shape: 'tp',
      label: '下数回合暴击增伤',
      skillEffect(c, a, h) {
        if ((c.state?.boss ?? 0) !== 0 || !c.self) return false;
        h.delayedAura(c, 1558, a[0], { op: 'critAmpAdd', pct: a[1] });
        c.log?.(`${c.self.name} 下 ${a[0]} 回合致命一击伤害额外提升 ${a[1]}%`);
        return true;
      },
    },

    // 1909 (王·鸾歌余音): 自身体力重置为最大体力 {0}%；若当前体力高于最大体力 {1}% 则回合结束后再触发一次（boss 无效）
    1909: {
      shape: 'pp',
      label: '改血满体与高半血回合末再满',
      skillEffect(c, a) {
        if ((c.state?.boss ?? 0) !== 0 || !c.self || c.self.hp <= 0) return false;
        const maxHp = Math.max(1, effectiveMaxHpOf(c.self));
        const wasAbove = c.self.hp * 100 > maxHp * a[1];
        const nextHp = Math.max(1, Math.min(maxHp, Math.floor((maxHp * a[0]) / 100)));
        c.self.hp = nextHp;
        c.log?.(`${c.self.name} 体力重置为最大体力的 ${a[0]}%（${nextHp}）`);
        if (wasAbove) {
          c.self.effects ??= [];
          c.self.effects.push({
            id: 1909,
            kind: 'pending',
            turns: null,
            hits: null,
            shield: null,
            bind: 'self',
            spec: { op: 'postEndSetHpPct', pct: a[0] },
          });
        }
        return true;
      },
    },

    // 2380 (繁嚣此寂): 自身下 {0} 次致命一击视为命中并强制执行命中效果（boss 无效）
    2380: {
      shape: 'n',
      label: '下数次暴击强命',
      skillEffect(c, a, h) {
        if ((c.state?.boss ?? 0) !== 0 || !c.self) return false;
        h.grantTurn(c.self, 2380, null, { spec: { op: 'forceHitCrit', left: a[0] } });
        c.log?.(`${c.self.name} 下 ${a[0]} 次致命一击视为命中并强制执行命中效果`);
        return true;
      },
    },

    // 2425 (王·圣语空心): 造成攻击伤害额外提升 {0}%（乘算 AMP_EXTRA），双方每 {1} 个 PP ≤{2} 技能提升 {3}%（boss 无效）
    2425: {
      shape: 'pnnp',
      label: '低PP乘算额外增伤',
      outgoing(c, a) {
        if ((c.state?.boss ?? 0) !== 0) return false;
        const allMoves = [...(c.self?.moves || []), ...(c.target?.moves || [])];
        const lowCount = allMoves.filter((m) => (m.pp ?? 0) <= a[2]).length;
        const steps = a[1] > 0 ? Math.floor(lowCount / a[1]) : 0;
        return applyOutgoingAmp(c, a[0] + steps * a[3], { extra: true });
      },
    },

    // 2426 (王·圣语空心): 击败对手耗半宁界（5 层不耗），每剩余 1 道令对方场地 1 回合无法造伤与附异常（boss 无效）
    2426: {
      shape: '',
      label: '击败耗半宁界封敌造伤与异常',
      after(c) {
        if ((c.state?.boss ?? 0) !== 0 || c.koEffectsBlocked) return false;
        if (c.targetHpBefore > 0 && c.target.hp <= 0) {
          const cur = ningjieLayers(c.self);
          if (cur > 0) {
            const spent = cur >= 5 ? 0 : Math.floor(cur / 2);
            const remain = cur - spent;
            if (cur < 5 && c.self.traitState?.['counter:ningjie']) {
              c.self.traitState['counter:ningjie'].n = remain;
            }
            const selfSide = c.side ?? c.state?.fighters?.indexOf(c.self) ?? -1;
            if (selfSide >= 0 && remain > 0 && c.state) {
              const ss = ensureSideStateObj(c.state, selfSide);
              ss.foeNoDmgStatusTurns = Math.max(ss.foeNoDmgStatusTurns ?? 0, remain);
              c.log?.(`${c.self.name} 击败对手，令对方 ${remain} 回合内无法造成伤害与附加异常`);
              return true;
            }
          }
        }
        return false;
      },
    },

    // 2427 (王·鸾歌余音): 耗半宁界（5 层锁层不耗且 remain=5），每剩余 1 道令对手 1 回合内属性技能命中效果失效（boss 无效）
    2427: {
      shape: '',
      label: '耗半宁界封对手属性技',
      skillEffect(c, _a, h) {
        if ((c.state?.boss ?? 0) !== 0 || !c.self) return false;
        const cur = ningjieLayers(c.self);
        if (cur <= 0) return false;
        const spent = cur >= 5 ? 0 : Math.floor(cur / 2);
        const remain = cur - spent;
        if (cur < 5 && c.self.traitState?.['counter:ningjie']) {
          c.self.traitState['counter:ningjie'].n = remain;
        }
        if (remain > 0) {
          h.grantTurn(c.self, 2427, remain, { spec: { op: 'blockStatus', actsOn: 'foe', chance: 100 } });
          c.log?.(`${c.self.name} 剩余 ${remain} 道宁界之律，令 ${c.target.name} ${remain} 回合内属性技能命中效果失效`);
          return true;
        }
        return false;
      },
    },

    // 2428 (繁嚣此寂): 自身宁界之律低于己方琼华之庇总层数时，获得等量宁界之律（上限 5；boss 无效）
    2428: {
      shape: '',
      label: '按琼华总层补宁界之律',
      skillEffect(c) {
        if ((c.state?.boss ?? 0) !== 0 || !c.self) return false;
        const side = c.side ?? c.state?.fighters?.indexOf(c.self) ?? -1;
        const team = (side >= 0 && c.state?.teams?.[side]) ? c.state.teams[side] : [c.self];
        const totalQionghua = team.reduce((sum, m) => sum + qionghuaLayers(m), 0);
        const cur = ningjieLayers(c.self);
        if (cur < totalQionghua && cur < 5) {
          const st = ensureTraitState(c.self);
          const rec = st['counter:ningjie'] ?? { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: cur };
          rec.n = Math.min(5, cur + totalQionghua);
          st['counter:ningjie'] = rec;
          c.log?.(`${c.self.name} 宁界之律低于己方琼华之庇（${totalQionghua}），获得 ${totalQionghua} 道宁界之律（当前 ${rec.n}）`);
          return true;
        }
        return false;
      },
    },

    // 2429 (万籁悦性): 对手仍处于回合类效果时（晚于 SE#879 断回合），令对手 {0} 项技能 PP 归零（boss 无效）
    2429: {
      shape: 'n',
      label: '敌有回合类则清PP',
      after(c, a, h) {
        if ((c.state?.boss ?? 0) !== 0 || !c.target || c.target.hp <= 0) return false;
        const hasRound = (c.target.effects || []).some(
          (e) => (e.kind === 'round' || e.kind === 'turn') && !e.countBased && !e.origin && (e.turns == null || e.turns > 0),
        );
        if (!hasRound) return false;
        const avail = (c.target.moves || []).filter((m) => m.pp > 0);
        const picked = h.pickSome(avail, a[0], c.random);
        const cleared = clearMoveSlotsPp(c.target, picked, c);
        if (cleared) c.log?.(`${c.target.name} 处于回合类效果，${picked.length} 项技能 PP 归零`);
        return Boolean(cleared);
      },
    },

    // 2432 (王·圣语空心): 每造成 {0} 次（>0）攻击伤害，己方下只精灵出战时按次独立随机恢复 {1} 点 PP（boss 无效）
    2432: {
      shape: 'nn',
      label: '红伤记账队友出战随机回PP',
      after(c, a) {
        if ((c.state?.boss ?? 0) !== 0 || !(c.dealt > 0) || !c.state) return false;
        const side = c.side ?? c.state.fighters?.indexOf(c.self) ?? -1;
        if (side < 0 || side > 1) return false;
        const ss = ensureSideStateObj(c.state, side);
        const pts = Math.max(1, Number(a[1]) || 1);
        ss.monica2432PpGrants = (ss.monica2432PpGrants ?? 0) + pts;
        return true;
      },
    },
  },
});

registerSpiritPlugin(monica3711, { replace: true });
