/**
 * #4930 帝皇铠甲 (effectIcon:2125) — Single-file autonomous spirit plugin.
 *
 * - 魂印（PVP，boss 无效，`effectIcon:2125` / `effectDes:549~553`）：
 *   1. 自身位于出战背包时监听 4 项五行印记条件（先附 5 回合印记再拦截/生效）：
 *      - 金之肃革（550）：己方被清 PP → 附己方 5 回合金之肃革；生效时清 PP 保留 5 点 PP；
 *      - 木之伸曲（551）：对方执行概率 ≤50% 异常附加 → 附对方 5 回合木之伸曲；生效时阻断 ≤50% 异常附加；
 *      - 水之掩藏（552）：对方场下精灵指定在场精灵为效果目标 → 附对方 5 回合水之掩藏并取消该指向效果；
 *      - 火土之烈岩（553）：己方攻击伤害因免疫、减少归 0 → 附己方 5 回合火土之烈岩；
 *        生效时攻击无视对手减伤至 50%，且己方异常抗性唯一最高项提升至 100%。
 *   2. 登场时：
 *      - 为己方附 5 回合金之肃革、火土之烈岩，为对方附 5 回合木之伸曲、水之掩藏（当回合末按标准 end 通用时点扣至 4）；
 *      - 若附加前场上已存在五行印记且新增 n 种（1 <= n <= 3），依次执行前 n 项消除（断回合、消强、解自身异常）：
 *        · 每有 1 项消除未成功，自身恢复 100 点体力；
 *        · 消除成功则随机附加 n 种异常（麻痹/感染/冰封/焚烬/石化无放回），每未触发 1 种令对手 1 回合技能无效。
 * - 专属核心技能 SideEffects（共享 SE 1303/1803/1874/1926/2162/2316/2532 保留在 effects/meta-batch4a.mjs）：
 *   - 1027 (五影必杀): 4 回合内自身不处于能力强化时使用技能附加 300 点固定伤害
 *   - 1818 (五门必杀): 4 回合内免疫并反弹受到的固定与百分比伤害
 *   - 2040 (帝皇降魔歼灭斩): 3 回合内对手主动切换下场令下只出战精灵 100% 臣服
 *   - 2527 (帝皇降魔歼灭斩): 双方场上五行印记每剩余 5 回合，己方 1 回合内免固伤与百分比伤害
 *   - 2528 (帝皇降魔歼灭斩): 击败对手时登记下回合开始回满血(1/1)，并在回血后使下次攻击附加实际恢复量 100% 百分比伤害
 *   - 2529 (五门必杀): 4 回合内对手处于臣服则无法行动（绑对手）
 *   - 2530 (乾坤极光): 技能效果时点 100% 令对手衰弱，未触发则解除自身异常
 *   - 2531 (帝皇降魔歼灭斩): 场上每有 1 种五行印记，攻击伤害通用加算提升 25%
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
  healSafe,
  effectiveMaxHpOf,
  hasTraitOp,
} from '../kernel/index.mjs';
import {
  applyOutgoingAmp,
  clearFoeStatUps,
} from '../effects/ops.mjs';
import { putStatus, rollStatusChance } from '../effects/conditional-status.mjs';
import {
  engineStatusFromClient,
  applyStatusResult,
  clearStatuses,
} from '../statuses.mjs';

const EMPEROR_ARMOR_ID = 4930;
const eng = (idx) => engineStatusFromClient(idx);

export const WUXING_MARKS = Object.freeze({
  JIN: '金之肃革',
  MU: '木之伸曲',
  SHUI: '水之掩藏',
  HUOTU: '火土之烈岩',
});

// 麻痹(5)、感染(13)、冰封(16)、焚烬(20)、石化(9)
const ENTRY_STATUS_POOL = Object.freeze([5, 13, 16, 20, 9]);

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

function hasEmperorArmorSoul(f) {
  if (!f || f.monsterId !== EMPEROR_ARMOR_ID || f.vanished) return false;
  return hasTraitOp(f, 'spirit:4930:onEntry')
    || hasTraitOp(f, 'emperorArmorEntry')
    || Boolean(f.traits?.length > 0 && f.soul?.id === 'effectIcon:2125');
}

// =================== 五行印记 Helpers ===================

export function wuxingMarkCount(state) {
  if (!state?.sideState) return 0;
  let kinds = 0;
  for (const s of [0, 1]) {
    const wx = state.sideState[s]?.wuxing;
    if (!wx) continue;
    for (const v of Object.values(wx)) {
      if (v > 0) kinds++;
    }
  }
  return kinds;
}

export function wuxingTotalTurns(state) {
  if (!state?.sideState) return 0;
  let total = 0;
  for (const s of [0, 1]) {
    const wx = state.sideState[s]?.wuxing;
    if (!wx) continue;
    for (const v of Object.values(wx)) {
      if (v > 0) total += v;
    }
  }
  return total;
}

export function grantWuxingMark(state, side, key, turns, log) {
  if (!state || side < 0 || !(turns > 0)) return false;
  const ss = ensureSideStateObj(state, side);
  if (!ss) return false;
  if (!ss.wuxing) ss.wuxing = {};
  ss.wuxing[key] = Math.max(ss.wuxing[key] ?? 0, turns);
  log?.(`五行印记「${key}」开启（${turns} 回合）`);
  return true;
}

export function hasEmperorArmorInBag(state, side) {
  if (!state || (state.boss ?? 0) !== 0 || side < 0) return false;
  return teamOf(state, side).some((f) => hasEmperorArmorSoul(f));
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
    if (wx) snap[s] = { ...wx };
  }
  return snap;
}

/**
 * 标准 end 通用时点扣减：所有活跃五行印记每回合末自然 -1（含登场/刷新当回合 5 -> 4，
 * 实效 5 回合，对齐 T144550 T23/T27/T30/T36 实机抓包）。
 */
export function tickWuxingTurns(state, _preRoundSnap, log) {
  if (!state?.sideState) return;
  for (let s = 0; s < 2; s++) {
    const wx = state.sideState[s]?.wuxing;
    if (!wx) continue;
    for (const key of Object.keys(wx)) {
      const cur = wx[key] ?? 0;
      if (cur > 0) {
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

/** 金之肃革 (550)：自身位于出战背包时己方被清 PP 附加 5 回合金之肃革；生效时清 PP 保留 5 点 PP。 */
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

/** 木之伸曲 (551)：对方执行概率 <=50% 异常附加时为对方附加 5 回合木之伸曲；生效时阻断 <=50% 异常附加。 */
export function onStatusChanceEmperorArmor(state, attacker, victim, chancePct, log) {
  if (!state || (state.boss ?? 0) !== 0 || !attacker || !victim || attacker === victim) {
    return { blocked: false };
  }
  if (!(chancePct <= 50)) return { blocked: false };
  const attSide = findSide(state, attacker);
  const vicSide = findSide(state, victim);
  if (attSide < 0 || vicSide < 0 || attSide === vicSide) return { blocked: false };
  if (hasEmperorArmorInBag(state, vicSide)) {
    grantWuxingMark(state, attSide, WUXING_MARKS.MU, 5, log);
  }
  if (hasWuxingMark(state, attSide, WUXING_MARKS.MU)) {
    log?.(`${attacker.name} 受「${WUXING_MARKS.MU}」影响，无法附加概率不高于 50% 的异常状态`);
    return { blocked: true };
  }
  return { blocked: false };
}

/** 水之掩藏 (552)：对方场下精灵指定在场精灵为目标时为对方附加 5 回合水之掩藏并取消之。 */
export function checkOffFieldTargetOnField(state, sourceSide, targetSide, log) {
  if (!state || (state.boss ?? 0) !== 0 || sourceSide < 0 || targetSide < 0) return false;
  const oppSide = 1 - sourceSide;
  if (hasEmperorArmorInBag(state, oppSide)) {
    grantWuxingMark(state, sourceSide, WUXING_MARKS.SHUI, 5, log);
  }
  if (hasWuxingMark(state, sourceSide, WUXING_MARKS.SHUI)) {
    log?.(`受「${WUXING_MARKS.SHUI}」影响，场下精灵指定在场精灵的效果被取消`);
    return true;
  }
  return false;
}

/** 火土之烈岩 (553)：己方攻击伤害因免疫、减少归 0 时为己方附加 5 回合火土之烈岩。 */
export function onAttackDamageZeroedByDefense(state, attackerSide, log) {
  if (!state || (state.boss ?? 0) !== 0 || attackerSide < 0) return false;
  if (!hasEmperorArmorInBag(state, attackerSide)) return false;
  grantWuxingMark(state, attackerSide, WUXING_MARKS.HUOTU, 5, log);
  syncWuxingFlags(state);
  return true;
}

// =================== Spirit Plugin Definition ===================

export const dihuangkaijia4930 = defineSpirit({
  id: EMPEROR_ARMOR_ID,
  slug: 'dihuangkaijia',
  name: '帝皇铠甲',
  soulId: 'effectIcon:2125',
  coreMoveIds: [38483, 29419, 29420, 38484, 38485],
  soulTextIncludes: ['金之肃革', '木之伸曲'],
  families: ['meta-emperor-armor-2125'],
  assumptions: [
    '帝皇铠甲（2125）：背包内按 4 项条件附加五行印记（金之肃革留5PP、木之伸曲阻≤50%异常、水之掩藏取消场下指向在场、火土之烈岩50%穿透减伤与唯一最高抗性100%，各 5 回合含当回合扣减）；登场附加全 4 印记，若此前场上已有印记则按新增数 n 执行前 n 项消除（每项未成功自身回 100 血），消除成功追附 n 种控制异常（每未触发 1 种令对手 1 回合技能无效）。',
  ],

  state: {
    stay: ['armor:lastHeal'],
  },

  rules: {
    [RULE_CHANNELS.ON_ROUND_LIFECYCLE]: {
      priority: 90,
      fn: ({ phase, state, bag, log }) => {
        if (phase === 'sync') {
          syncWuxingFlags(state);
          return true;
        }
        if (phase === 'preRound') {
          if (bag) bag.wuxingPreRound = snapshotWuxingTurns(state);
          return true;
        }
        if (phase === 'postRound') {
          tickWuxingTurns(state, bag?.wuxingPreRound, log);
          return true;
        }
        return false;
      },
    },

    [RULE_CHANNELS.OFF_FIELD_INTERCEPT]: {
      priority: 100,
      fn: ({ state, sourceSide, targetSide, log }) =>
        checkOffFieldTargetOnField(state, sourceSide, targetSide, log),
    },

    [RULE_CHANNELS.ON_CLEAR_PP_KEEP]: {
      priority: 100,
      fn: ({ state, target, slot, log }) =>
        applyJinWuxingPpKeep(state, target, slot, log),
    },

    [RULE_CHANNELS.BLOCKS_STATUS_CHANCE]: {
      priority: 100,
      fn: ({ state, attacker, victim, chance, log }) =>
        onStatusChanceEmperorArmor(state, attacker, victim, chance, log).blocked,
    },

    [RULE_CHANNELS.ON_ATTACK_ZEROED_BY_DEFENSE]: {
      priority: 100,
      fn: ({ state, attackerSide, log }) =>
        onAttackDamageZeroedByDefense(state, attackerSide, log),
    },

    [RULE_CHANNELS.PIERCE_DAMAGE_REDUCTION]: {
      priority: 100,
      fn: ({ state, side }) => ((state?.boss ?? 0) === 0 && hasHuotuMark(state, side) ? 50 : 0),
    },
  },

  timings: {
    onEntry(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx) || !ctx.state) return false;
      const self = getSelf(ctx);
      const foe = getFoe(ctx);
      if (!self) return false;
      const side = findSide(ctx.state, self);
      if (side < 0) return false;
      const foeSide = 1 - side;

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

      // 若附加前场上已存在五行印记，则按新增种数 n (1..3) 依次执行：
      // 1. 消对手回合类效果、2. 消对手能力提升状态、3. 解自身异常状态
      // 每有 1 项消除未成功自身恢复 100 点体力；消除成功则随机附加 n 种控制异常，
      // 每未触发 1 种异常令对手 1 回合技能无效。
      if (beforeTotal > 0 && added > 0) {
        const n = Math.min(3, added);
        let clearedCount = 0;
        let failedClearCount = 0;

        for (let i = 0; i < n; i++) {
          let cleared = false;
          if (i === 0 && foe) {
            cleared = (ctx.clearRound?.(foe)?.cleared ?? 0) > 0;
          } else if (i === 1 && foe) {
            cleared = clearFoeStatUps(ctx, foe).changed;
          } else if (i === 2) {
            cleared = clearStatuses(self, ctx).length > 0;
          }
          if (cleared) clearedCount++;
          else failedClearCount++;
        }

        if (failedClearCount > 0 && self.hp > 0) {
          const healAmt = failedClearCount * 100;
          const gained = healSafe(ctx, self, healAmt);
          ctx.log?.(`${self.name} 登场有 ${failedClearCount} 项消除未成功，自身恢复 ${gained} 点体力`);
        }

        if (clearedCount > 0 && foe?.hp > 0) {
          const pool = [...ENTRY_STATUS_POOL];
          let failedStatusCount = 0;
          if (ctx.observed) {
            const anyOk = Boolean(ctx.observedStatusSucceeded?.(foe, pool));
            failedStatusCount = anyOk ? 0 : n;
          } else {
            const rand = typeof ctx.random === 'function' ? ctx.random : Math.random;
            for (let i = 0; i < n && pool.length > 0; i++) {
              const pickIdx = Math.floor(rand() * pool.length);
              const sid = pool.splice(pickIdx, 1)[0];
              const blocked = ctx.blocksStatus?.(foe, sid);
              const r = blocked
                ? { succeeded: false }
                : applyStatusResult(foe, sid, null, ctx.log ?? (() => {}), self, rand);
              if (!r.succeeded) failedStatusCount++;
            }
          }

          if (failedStatusCount > 0 && foe.hp > 0) {
            foe.effects ??= [];
            for (const op of ['blockAttack', 'blockStatus']) {
              foe.effects.push({
                id: 2125,
                kind: 'turn',
                turns: failedStatusCount,
                hits: null,
                shield: null,
                bind: 'target',
                origin: 'soul',
                spec: { op, chance: 100 },
              });
            }
            ctx.log?.(`${self.name} 登场控场有 ${failedStatusCount} 种异常未触发，令 ${foe.name} ${failedStatusCount} 回合技能无效`);
          }
        }
      }
      return true;
    },

    turnStart(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
      const self = getSelf(ctx);
      if (!self || self.hp <= 0) return false;
      const st = ensureTraitState(self);
      const pending = st['armor:koHeal'];
      if (pending?.a === 1) {
        const frac = pending.n || 1;
        const pct = pending.pct ?? 100;
        pending.a = 0;
        const gained = healSafe(ctx, self, Math.floor(effectiveMaxHpOf(self) / Math.max(1, frac)));
        const round = getRound(ctx);
        st['armor:lastHeal'] = { k: 'counter', a: 1, p: 0, l: 0, b: round, e: 0, n: gained };
        if (gained > 0) {
          self.effects ??= [];
          self.effects.push({
            id: 2528,
            kind: 'turn',
            turns: null,
            hits: 1,
            shield: null,
            bind: 'self',
            spec: { op: 'outgoingBonusPinkFromHeal', pct, healAmount: gained, healFrac: 0 },
          });
        }
        ctx.log?.(`${self.name} 击败回血触发，恢复 ${gained} 点体力`);
        return true;
      }
      return false;
    },
  },

  sideEffects: {
    // 1027 (五影必杀): {0} 回合内自身不处于能力强化时使用技能附加 {1} 点固定伤害
    1027: {
      shape: 'tn',
      after(c, a, h) {
        if ((c.state?.boss ?? 0) !== 0) return false;
        h.grantTurn(c.self, 1027, a[0], { spec: { op: 'customSkillAura', kind: 'noUpFixedDmg', amount: a[1] } });
        return true;
      },
    },

    // 1818 (五门必杀): {0} 回合内免疫并反弹受到的固定伤害和百分比伤害
    1818: {
      shape: 't',
      after(c, a, h) {
        if ((c.state?.boss ?? 0) !== 0) return false;
        h.grantTurn(c.self, 1818, a[0], { spec: { op: 'immuneReflectPink' } });
        c.log?.(`${c.self.name} ${a[0]} 回合内免疫并反弹固定与百分比伤害`);
        return true;
      },
    },

    // 2040 (帝皇降魔歼灭斩): {0} 回合内对手主动切换下场令下只出战精灵 {1}% 陷入 {2}（臣服）
    2040: {
      shape: 'tcD',
      after(c, a) {
        if ((c.state?.boss ?? 0) !== 0 || !c.state) return false;
        const foeSide = findSide(c.state, c.target);
        if (foeSide >= 0) {
          ensureSideStateObj(c.state, foeSide).switchInStatusTrap = {
            turns: a[0],
            chance: a[1],
            statusId: eng(a[2]),
          };
          return true;
        }
        return false;
      },
    },

    // 2527 (帝皇降魔歼灭斩): 双方场上五行印记每剩余 {0} 回合，己方 {1} 回合内免疫固定与百分比伤害
    2527: {
      shape: 'nt',
      after(c, a) {
        if ((c.state?.boss ?? 0) !== 0 || !c.state) return false;
        const tot = wuxingTotalTurns(c.state);
        const t = a[0] > 0 ? Math.floor(tot / a[0]) * a[1] : 0;
        if (t > 0) {
          const side = c.side ?? findSide(c.state, c.self);
          if (side < 0) return false;
          const ss = ensureSideStateObj(c.state, side);
          ss.armorPinkUntil = Math.max(ss.armorPinkUntil ?? 0, (c.state.round ?? 0) + t - 1);
          c.log?.(`${c.self.name} 借五行印记 ${t} 回合内免疫固定与百分比伤害`);
          return true;
        }
        return false;
      },
    },

    // 2528 (帝皇降魔歼灭斩): 击败对手时登记下回合开始恢复 1/{0} 最大体力并使下次攻击附加恢复量 {1}% 百分比伤害
    // 不在击杀当回合提前挂 outgoingBonusPinkFromHeal，避免同回合被消费或按 maxHp 错误回退。
    2528: {
      shape: 'fp',
      after(c, a) {
        if ((c.state?.boss ?? 0) !== 0 || c.koEffectsBlocked) return false;
        if (c.targetHpBefore > 0 && c.target.hp <= 0) {
          const ts = ensureTraitState(c.self);
          ts['armor:koHeal'] = {
            k: 'mark',
            a: 1,
            p: 0,
            l: 1,
            b: getRound(c),
            e: 0,
            n: a[0] || 1,
            pct: a[1] ?? 100,
          };
          return true;
        }
        return false;
      },
    },

    // 2529 (五门必杀): {0} 回合内若对手处于 {1}（臣服）则无法行动（绑对手）
    2529: {
      shape: 'tD',
      after(c, a, h) {
        if ((c.state?.boss ?? 0) !== 0 || !c.target || c.target.hp <= 0) return false;
        h.grantTurn(c.target, 2529, a[0], { spec: { op: 'immobilizeIfStatus', statusId: eng(a[1]) } });
        return true;
      },
    },

    // 2530 (乾坤极光): 技能效果时点 {0}% 令对手 {1}（衰弱），未触发则解除自身所处异常状态
    2530: {
      shape: 'cD',
      skillEffect(c, a) {
        if ((c.state?.boss ?? 0) !== 0 || !c.self || !c.target || c.target.hp <= 0) return false;
        const sid = eng(a[1]);
        if (sid && rollStatusChance(c, a[0], { statusId: sid }) && putStatus(c, 'foe', sid, null)) {
          return true;
        }
        if (c.self.statuses?.length) {
          clearStatuses(c.self, c);
          c.log?.(`${c.self.name} 异常未触发，解除了自身异常状态`);
          return true;
        }
        return false;
      },
    },

    // 2531 (帝皇降魔歼灭斩): 场上每有 1 种五行印记，自身造成的攻击伤害通用加算提升 {0}%
    2531: {
      shape: 'p',
      outgoing(c, a) {
        if ((c.state?.boss ?? 0) !== 0) return false;
        const cnt = wuxingMarkCount(c.state);
        if (cnt > 0) {
          applyOutgoingAmp(c, cnt * a[0], { extra: false });
          return true;
        }
        return false;
      },
    },
  },
});

registerSpiritPlugin(dihuangkaijia4930);
