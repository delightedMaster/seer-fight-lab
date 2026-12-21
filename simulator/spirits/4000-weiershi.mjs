/**
 * #4000 薇尔诗 (effectIcon:2098) — Single-file autonomous spirit plugin.
 *
 * - 魂印「薇」（PVP，boss 无效，`effectIcon:2098`）：
 *   1. S1 全局光环：自身存活且未消逝于出战阵容时（在场或场下），双方场下精灵无法指定场上精灵为效果对象
 *      （通过 `RULE_CHANNELS.OFF_FIELD_BLOCKED` 统一接入全引擎）。
 *   2. S2 黄金万象：自身非消逝阵亡时（`onKo`），为己方全部存活未消逝队友附加「黄金万象」；
 *      持有队友登场时（`RULE_CHANNELS.ON_FIGHTER_ENTER`）消耗「黄金万象」，消除对手回合类效果与能力提升
 *      （经 `clearFoeStatUps` 遵守 `blocksClearStatUp` 并触发 `procStatUpClearedAuras`），
 *      消除任一项成功则追加 1 回合免异常状态；且薇尔诗（未消逝）在胜负结算中视为存活。
 *   3. S3 / S4 相邻位（按未消逝阵容实时判定，空位不视作存活）：
 *      - 相邻存活：受到攻击技能伤害（`afterHit`）或属性技能伤害（`BATTLE_EVENTS.DAMAGE_COMMITTED`）后，
 *        恢复最大体力 1/3 并附加溢出量 26% 的真实伤害；
 *      - 相邻死亡：本场战斗免疫能力下降（`RULE_CHANNELS.BLOCKS_STAT_DOWN`）。
 *   4. S5 / S6 隔位（按未消逝阵容实时判定，空位不视作存活）：
 *      - 隔位存活：登场时双方在场精灵本场战斗免疫下 1 次异常状态（不可传承次免 ×1，记录所免异常供 SE#2497 使用）；
 *      - 隔位死亡：本场战斗自身免疫异常状态（`RULE_CHANNELS.BLOCKS_STATUS`）。
 *   5. S7 / S8 己方首位（未消逝阵容 `[0]`）：
 *      - 首位存活：己方全队每损失 1% 体力，自身攻击伤害提升 1%（通用加算增伤，不计消逝精灵）；
 *      - 首位死亡：本场战斗自身免疫百分比伤害（`RULE_CHANNELS.IMMUNE_PINK` + `modifyDamage`）。
 *   6. S9 / S10 己方末位（未消逝阵容 `[length - 1]`）：
 *      - 末位存活：对手使用任意技能（攻击或属性）后，自身全技能恢复 1 点 PP（`RULE_CHANNELS.ON_FOE_SKILL_COMPLETE`）；
 *      - 末位死亡：本场战斗自身免疫固定伤害（`RULE_CHANNELS.IMMUNE_PINK` + `modifyDamage`）。
 *
 * - 专属核心技能 SideEffects（17 项，共享 SE `697/843/881/946/1347/1440/1767/1892/1922/2075/2351` 保留在共享模块）：
 *   - 190  (虚空之遗):     5 回合内受到攻击消除对手所有能力提升
 *   - 412  (天辉圣印):     体力低于 1/2 时每次攻击不消耗 PP
 *   - 1524 (自由之荣光):   技效时点将自身能力下降反馈给对手（遵守自身锁弱 & 校验目标实际降级）；成功回满，失败解自身弱
 *   - 1880 (向未来的祈愿): 技效时点吸取对手能力提升；成功下 1 回合攻伤 +100%，吸前无强化则下 2 回合先制 +1
 *   - 2228 (沙海之萌芽):   技效时点绑对手：2 回合内对手造成的固定/百分比伤害减少 80%（经 `PINK_INCOMING_SCALE` 乘算）
 *   - 2488 (沙海之萌芽):   固有：上回合任一方受过真实伤害时先制 +3、获本系加成并以神灵系(223)结算
 *   - 2489 (白皑之纷争):   固有：对手处于异常状态时先制 +3、获本系加成并以神灵系(223)结算
 *   - 2490 (乐园之初诞):   固有：此技能微弱对手时先制 +3、获本系加成并以神灵系(223)结算
 *   - 2491 (自由之荣光):   固有：上回合被清除 PP 时先制 +3、获本系加成并以神灵系(223)结算
 *   - 2492 (沙海之萌芽):   技效时点消除双方护盾与护罩；总额相等则绑对手 2 回合锁切 + 封属
 *   - 2493 (自由之荣光):   恢复全技能 4 PP，每恢复 1 点汲取 17×2^先制 真实伤害
 *   - 2494 (白皑之纷争):   上回合受攻伤则附加 170×2^floor(对手攻/260) 冰/神灵系属性伤害（触发 2489 乘 1.5× STAB 并接入锁伤与 697 穿锁）
 *   - 2495 (白皑之纷争):   技效时点：上回合未受攻伤（基于回合初快照，不被本回合后手受击覆盖）获得 26% 最大体力护盾与护罩
 *   - 2497 (白皑之纷争):   技效时点解除自身异常；若含当前在场登场次免所免异常则本场战斗己方永久免疫此异常
 *   - 2498 (沙海之萌芽):   技效时点断回合，成功令对手烧伤+冻伤，每未触发 1 种当次攻击伤害 ×2（乘算 `ampExtraMuls`）
 *   - 2500 (向未来的祈愿): 固有：以自然(20)/光(12)/冰(9)/超能(10)/神灵(223)中最优系别计算克制倍数
 *   - 2501 (乐园之初诞):   技能无效/未命中时以 50×2^floor(特攻/260) 威力重新结算伤害（配合 engine 保留固有 2490）
 */
import {
  RULE_CHANNELS,
  BATTLE_EVENTS,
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
  STAT_KEYS,
  addStage,
  clearStageSign,
  hasStatUp,
  hasLockStatDownOn,
} from '../kernel/index.mjs';
import {
  applyOutgoingAmp,
  applyChanneledDamage,
  breakShield,
  clearFoeStatUps,
} from '../effects/ops.mjs';
import { putStatus } from '../effects/conditional-status.mjs';
import { takeFoeUp } from '../effects/conditional-stage.mjs';
import {
  STATUS_DEFS,
  engineStatusFromClient,
  clearStatuses,
} from '../statuses.mjs';

const WEIERSHI_ID = 4000;
const DIVINE_TYPE_ID = 223;
const eng = (idx) => engineStatusFromClient(idx);

export const WEIERSHI_2098_ASSUMPTION =
  '薇尔诗（2098）：存活时封锁双方场下指定场上；阵亡为己方全体存活队友附黄金万象（登场双消成功获 1 回合免异常，胜负结算视作存活）；按未消逝阵容相邻/隔位/首末位存亡动态激活受击回 1/3 血并附溢出 26% 真伤/免弱、登场双免 1 次异常/免异常、全队损血增伤/免百分比、对手用技全技能 +1 PP/免固伤。';

function hasWeiershiSoul(f) {
  return Boolean(
    f
    && f.monsterId === WEIERSHI_ID
    && f.traits?.length > 0
    && (f.soul?.id == null || f.soul.id === 'effectIcon:2098'),
  );
}

function isLiveWeiershiForBenchBlock(f) {
  return Boolean(
    f
    && f.monsterId === WEIERSHI_ID
    && f.hp > 0
    && !f.vanished
    && (f.traits?.length > 0 || f.soul?.id === 'effectIcon:2098'),
  );
}

/**
 * 黄金万象胜负结算判活辅助：薇尔诗非消逝阵亡且已触发黄金万象时，在回合上限胜负结算中视作存活 1 只。
 * @param {object} fighter
 * @returns {boolean}
 */
export function weiershiCountsAliveForTiebreak(fighter) {
  return Boolean(
    fighter
    && fighter.monsterId === WEIERSHI_ID
    && !fighter.vanished
    && fighter.hp <= 0
    && fighter.traitState?.['wei:goldenCountsAlive']?.a === 1,
  );
}

/**
 * 实时同步薇尔诗与相邻/隔位/首末位队友的存亡状态（按未消逝阵容实时判定；空位不视作存活）。
 * 1v1 无 `state.teams` 时保留单测手动预设标记，未预设时相邻/隔位默认 0（无对应队友）。
 */
export function syncWeiershiTeamMarks(self, state, side) {
  const st = ensureTraitState(self);
  const s = (side != null && side >= 0) ? side : (state?.fighters?.indexOf(self) ?? -1);
  if (s >= 0 && Array.isArray(state?.teams?.[s])) {
    const team = state.teams[s].filter((m) => m && !m.vanished);
    const idx = team.indexOf(self);
    const slot = idx >= 0 ? idx : Math.min(team.length - 1, Math.max(0, state.active?.[s] ?? 0));
    const adj = [team[slot - 1], team[slot + 1]].filter(Boolean);
    const gap = [team[slot - 2], team[slot + 2]].filter(Boolean);
    const first = team[0] ?? null;
    const last = team[team.length - 1] ?? null;
    st['wei:adjAlive'] = { k: 'mark', a: adj.some((m) => m.hp > 0) ? 1 : 0, p: 0, l: 1, b: 0, e: 0 };
    st['wei:adjDead'] = { k: 'mark', a: adj.some((m) => m.hp <= 0) ? 1 : 0, p: 0, l: 1, b: 0, e: 0 };
    st['wei:gapAlive'] = { k: 'mark', a: gap.some((m) => m.hp > 0) ? 1 : 0, p: 0, l: 1, b: 0, e: 0 };
    st['wei:gapDead'] = { k: 'mark', a: gap.some((m) => m.hp <= 0) ? 1 : 0, p: 0, l: 1, b: 0, e: 0 };
    st['wei:firstDead'] = { k: 'mark', a: first && first.hp <= 0 ? 1 : 0, p: 0, l: 1, b: 0, e: 0 };
    st['wei:lastDead'] = { k: 'mark', a: last && last.hp <= 0 ? 1 : 0, p: 0, l: 1, b: 0, e: 0 };
    return { adj, gap, first, last };
  }
  if (!st['wei:adjAlive']) st['wei:adjAlive'] = { k: 'mark', a: 0, p: 0, l: 1, b: 0, e: 0 };
  if (!st['wei:adjDead']) st['wei:adjDead'] = { k: 'mark', a: 0, p: 0, l: 1, b: 0, e: 0 };
  if (!st['wei:gapAlive']) st['wei:gapAlive'] = { k: 'mark', a: 0, p: 0, l: 1, b: 0, e: 0 };
  if (!st['wei:gapDead']) st['wei:gapDead'] = { k: 'mark', a: 0, p: 0, l: 1, b: 0, e: 0 };
  if (!st['wei:firstDead']) st['wei:firstDead'] = { k: 'mark', a: self.hp <= 0 ? 1 : 0, p: 0, l: 1, b: 0, e: 0 };
  if (!st['wei:lastDead']) st['wei:lastDead'] = { k: 'mark', a: self.hp <= 0 ? 1 : 0, p: 0, l: 1, b: 0, e: 0 };
  return { adj: [], gap: [], first: self, last: self };
}

/** 读取上回合受攻击伤害快照（由 preRound 快照锁定，防止本回合后手受击覆盖 lastAttackTakenRound）。 */
function getPrevRoundAttackInfo(self, round) {
  const snap = self?.traitState?.['wei:prevRoundAtk'];
  if (snap && snap.b === round) {
    return { took: snap.a === 1, stat: snap.a === 1 ? snap.p : null };
  }
  if (self?.lastAttackTakenRound === round - 1) {
    return { took: true, stat: self.lastAttackStat ?? 0 };
  }
  if (self?.lastAttackTakenRound === round && self.previousAttackStat != null) {
    return { took: true, stat: self.previousAttackStat };
  }
  return { took: false, stat: null };
}

/** 触发 S3 相邻存活受击回 1/3 血 + 溢出量 26% 真实伤害（攻击伤害与属性技能伤害共用）。 */
function triggerAdjacentAliveHealAndOverflow(self, foe, state, side, healFn, damageFn, log) {
  if (!self || self.hp <= 0 || !foe) return false;
  syncWeiershiTeamMarks(self, state, side);
  if (self.traitState?.['wei:adjAlive']?.a !== 1) return false;
  const maxHp = effectiveMaxHpOf(self);
  const want = Math.floor(maxHp / 3);
  if (!(want > 0)) return false;
  const gained = typeof healFn === 'function' ? healFn(self, want) : 0;
  const overflow = Math.max(0, want - gained);
  if (overflow > 0 && foe.hp > 0 && typeof damageFn === 'function') {
    const td = damageFn(foe, Math.floor(overflow * 0.26), { channel: 'trueDamage', source: self });
    if (td > 0) log?.(`${self.name} 溢出回血附加 ${td} 点真实伤害`);
  }
  return true;
}

/** 计算攻击方身上 `SE#2228`（绑对手）导致的固定/百分比伤害乘算系数。 */
function foePinkOutgoingReduceFactor(source) {
  if (!source?.effects?.length) return 1;
  let factor = 1;
  for (const e of source.effects) {
    if (!e || e.delay || (e.turns != null && e.turns <= 0)) continue;
    if (e.spec?.op !== 'foePinkOutgoingReduce') continue;
    const pct = Math.max(0, Math.min(100, Number(e.spec.pct) || 0));
    factor *= (100 - pct) / 100;
  }
  return factor;
}

export const weiershi4000 = defineSpirit({
  id: WEIERSHI_ID,
  slug: 'weiershi',
  name: '薇尔诗',
  soulId: 'effectIcon:2098',
  coreMoveIds: [38420, 29371, 38421, 38422, 38423, 32106, 22638],
  soulTextIncludes: ['黄金万象', '自身相邻的精灵存活时'],
  families: ['meta-weiershi-2098'],
  assumptions: [WEIERSHI_2098_ASSUMPTION],

  state: {
    stay: ['wei:prevRoundAtk'],
  },

  rules: {
    // S1: 薇尔诗存活且未消逝于出战阵容时，双方场下精灵无法指定场上精灵为效果对象
    [RULE_CHANNELS.OFF_FIELD_BLOCKED]: {
      priority: 100,
      fn: ({ state }) => {
        if (!state || !isPvpBattle(state)) return false;
        const all = Array.isArray(state.teams)
          ? [...(state.teams[0] || []), ...(state.teams[1] || [])]
          : (state.fighters || []);
        return all.some((f) => isLiveWeiershiForBenchBlock(f));
      },
    },

    // S2: 黄金万象登场消耗 —— 消除对手回合类效果与能力提升，消除任一项成功追加 1 回合免疫异常
    [RULE_CHANNELS.ON_FIGHTER_ENTER]: {
      priority: 95,
      fn: ({ state, side, fighter, foe, log, clearRound, random, damage, heal, addShield, applyPink }) => {
        if (!state || !isPvpBattle(state) || !fighter || fighter.hp <= 0) return false;
        if (fighter.traitState?.['wei:goldenWanxiang']?.a !== 1) return false;
        delete fighter.traitState['wei:goldenWanxiang'];

        let clearedAny = false;
        if (foe && foe.hp > 0) {
          const roundRes = typeof clearRound === 'function'
            ? clearRound(foe)
            : { cleared: 0, blocked: false };
          const clearCtx = {
            state,
            self: fighter,
            target: foe,
            foe,
            side,
            log: log ?? (() => {}),
            random,
            damage,
            heal,
            clearRound,
            addShield,
            applyPink: typeof applyPink === 'function' ? applyPink : (_who, n) => Math.max(0, Math.floor(n)),
            blocksClearStatUp: (t) => queryRuleAny(RULE_CHANNELS.BLOCKS_CLEAR_STAT_UP, {
              target: t, attacker: fighter, state,
            }),
          };
          const statRes = clearFoeStatUps(clearCtx, foe);
          if ((!roundRes.blocked && roundRes.cleared > 0) || statRes.changed) {
            clearedAny = true;
          }
        }

        if (clearedAny) {
          fighter.effects ??= [];
          fighter.effects.push({
            id: 48, kind: 'round', turns: 1, hits: null, shield: null,
            bind: 'self', origin: 'soul', spec: { op: 'immuneStatus' },
          });
          log?.(`${fighter.name} 消耗「黄金万象」，消除对手回合类效果与能力提升成功并获得 1 回合免控`);
        } else {
          log?.(`${fighter.name} 消耗「黄金万象」，但未能消除对手回合类效果或能力提升`);
        }
        return true;
      },
    },

    // S4: 相邻精灵死亡 -> 本场战斗免疫能力下降
    [RULE_CHANNELS.BLOCKS_STAT_DOWN]: {
      priority: 40,
      fn: ({ fighter, battle }) => {
        if (!isPvpBattle(battle) || !hasWeiershiSoul(fighter)) return false;
        const side = battle?.fighters?.indexOf(fighter) ?? -1;
        syncWeiershiTeamMarks(fighter, battle, side);
        return fighter.traitState?.['wei:adjDead']?.a === 1;
      },
    },

    // S6: 隔位精灵死亡 -> 本场战斗免疫异常状态
    [RULE_CHANNELS.BLOCKS_STATUS]: {
      priority: 30,
      fn: ({ fighter, battle }) => {
        if (!isPvpBattle(battle) || !hasWeiershiSoul(fighter)) return false;
        const side = battle?.fighters?.indexOf(fighter) ?? -1;
        syncWeiershiTeamMarks(fighter, battle, side);
        return fighter.traitState?.['wei:gapDead']?.a === 1;
      },
    },

    // SE#2497 己方永久免疫特定单项异常（全局，队友离场/无魂印同样生效）
    [RULE_CHANNELS.BLOCKS_STATUS_GLOBAL]: {
      priority: 35,
      fn: ({ fighter, statusId, battle }) => {
        if (!isPvpBattle(battle) || !fighter || statusId == null) return false;
        return fighter.traitState?.[`wei:immune:${statusId}`]?.a === 1;
      },
    },

    // S8 / S10: 首位死亡免疫百分比伤害、末位死亡免疫固定伤害（接入粉伤统一免疫通道，支持 4354 SE#1788 等免粉检测）
    [RULE_CHANNELS.IMMUNE_PINK]: {
      priority: 50,
      fn: ({ fighter, channel, state, fSide }) => {
        if (!isPvpBattle(state) || !hasWeiershiSoul(fighter)) return false;
        const side = (fSide != null && fSide >= 0) ? fSide : (state?.fighters?.indexOf(fighter) ?? -1);
        syncWeiershiTeamMarks(fighter, state, side);
        if (channel === 'percent' && fighter.traitState?.['wei:firstDead']?.a === 1) return true;
        if (channel === 'fixed' && fighter.traitState?.['wei:lastDead']?.a === 1) return true;
        return false;
      },
    },

    // S9: 己方末位精灵存活 -> 对手使用技能后自身全技能恢复 1 点 PP
    [RULE_CHANNELS.ON_FOE_SKILL_COMPLETE]: {
      priority: 110,
      fn: ({ self, state, ctx }) => {
        if (!ctx || isApprox(ctx) || !isPvpBattle(state)) return false;
        if (!self || self.hp <= 0 || !hasWeiershiSoul(self)) return false;
        const side = ctx.side ?? state?.fighters?.indexOf(self) ?? -1;
        syncWeiershiTeamMarks(self, state, side);
        if (self.traitState?.['wei:lastDead']?.a === 1) return false;
        let restored = 0;
        for (const sl of self.moves || []) {
          if ((sl.maxPp ?? 0) > sl.pp) {
            sl.pp += 1;
            restored += 1;
          }
        }
        if (restored > 0) {
          ctx.log?.(`${self.name} 末位存活生效：对手使用技能后自身全技能恢复 1 点 PP`);
        }
        return restored > 0;
      },
    },

    // SE#2228 (绑对手): 2 回合内对手造成的固定伤害和百分比伤害减少 80%（乘算减粉）
    [RULE_CHANNELS.PINK_INCOMING_SCALE]: {
      priority: 60,
      fn: ({ source, channel, state }) => {
        if (!isPvpBattle(state) || !source) return 1;
        if (channel !== 'fixed' && channel !== 'percent') return 1;
        return foePinkOutgoingReduceFactor(source);
      },
    },

    // 回合初快照上回合受击状态（供 SE#2494 & SE#2495 精确判定，不被本回合后手先挨打覆盖）
    [RULE_CHANNELS.ON_ROUND_LIFECYCLE]: {
      priority: 50,
      fn: ({ phase, state }) => {
        if (phase !== 'preRound' || !state?.fighters) return false;
        const round = state.round ?? 0;
        for (const f of state.fighters) {
          if (!f || f.hp <= 0) continue;
          const has2494Or2495 = f.monsterId === WEIERSHI_ID
            || f.moves?.some((sl) => sl?.id === 29371);
          if (!has2494Or2495) continue;
          const ts = ensureTraitState(f);
          const tookPrev = f.lastAttackTakenRound === round - 1;
          ts['wei:prevRoundAtk'] = {
            k: 'mark',
            a: tookPrev ? 1 : 0,
            p: tookPrev ? (f.lastAttackStat ?? 0) : 0,
            l: 0,
            b: round,
            e: 0,
          };
        }
        return true;
      },
    },
  },

  events: {
    // S3 补全属性技能伤害（如白皑之纷争 / 龙琰等 channel === 'attribute'）触发相邻存活回血 + 溢出 26% 真伤
    [BATTLE_EVENTS.DAMAGE_COMMITTED]: {
      priority: 90,
      fn: (event, ctx) => {
        const { target, source, result } = event.payload || {};
        const state = ctx?.state;
        if (!state || !isPvpBattle(state)) return;
        if (result?.channel !== 'attribute' || !(result.hpLoss > 0)) return;
        if (!target || target.hp <= 0 || !source || source === target || !hasWeiershiSoul(target)) return;
        const side = state.fighters?.indexOf(target) ?? -1;
        triggerAdjacentAliveHealAndOverflow(
          target, source, state, side,
          (who, amt) => (typeof ctx.heal === 'function' ? ctx.heal(who, amt) : healSafe(ctx, who, amt)),
          ctx.damage,
          ctx.log,
        );
      },
    },
  },

  timings: {
    // S5: 隔位精灵存活 -> 登场时双方在场精灵获得 1 次不可传承异常免疫（不清除已记录的 wei:entryImmune，供同驻场 SE#2497 判定）
    onEntry(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
      const self = getSelf(ctx);
      if (!self) return false;
      const side = ctx.side ?? ctx.state?.fighters?.indexOf(self) ?? 0;
      const { gap } = syncWeiershiTeamMarks(self, ctx.state, side);
      if (gap.some((m) => m.hp > 0)) {
        for (const f of ctx.state?.fighters || [self]) {
          if (!f || f.hp <= 0) continue;
          f.effects ??= [];
          f.effects.push({
            id: 2098, kind: 'turn', turns: null, hits: null, shield: null,
            bind: 'self', countBased: true, origin: 'soul',
            spec: { op: 'immuneStatusCharges', left: 1 },
          });
        }
        return true;
      }
      return false;
    },

    // S7: 己方首位精灵存活 -> 己方每损失 1% 体力，自身造成的攻击伤害提升 1%（通用加算增伤，不计消逝精灵）
    modifyOutgoing: {
      approx: true,
      fn(ctx) {
        if (!isPvpBattle(ctx)) return false;
        const self = getSelf(ctx);
        if (!self || self.hp <= 0) return false;
        const side = ctx.side ?? ctx.state?.fighters?.indexOf(self) ?? -1;
        syncWeiershiTeamMarks(self, ctx.state, side);
        if (self.traitState?.['wei:firstDead']?.a === 1) return false;
        const team = (side >= 0 && Array.isArray(ctx.state?.teams?.[side])) ? ctx.state.teams[side] : [self];
        let totalMax = 0;
        let totalHp = 0;
        for (const m of team) {
          if (!m || m.vanished) continue;
          const mMax = Math.max(1, effectiveMaxHpOf(m));
          totalMax += mMax;
          totalHp += Math.max(0, Math.min(mMax, m.hp ?? 0));
        }
        const lostPct = Math.max(0, Math.min(100, Math.floor(((totalMax - totalHp) * 100) / Math.max(1, totalMax))));
        if (lostPct > 0) {
          applyOutgoingAmp(ctx, lostPct, { extra: false });
          return true;
        }
        return false;
      },
    },

    // S8 / S10: 首位死亡免百分比、末位死亡免固伤（兼容非引擎直调与 modifyDamage 单测）
    modifyDamage(ctx) {
      if (!isPvpBattle(ctx) || ctx.ignoreImmunity) return false;
      const self = getSelf(ctx);
      if (!self) return false;
      const side = ctx.side ?? ctx.state?.fighters?.indexOf(self) ?? -1;
      syncWeiershiTeamMarks(self, ctx.state, side);
      if (ctx.channel === 'percent' && self.traitState?.['wei:firstDead']?.a === 1) {
        ctx.incomingMul = 0;
        return true;
      }
      if (ctx.channel === 'fixed' && self.traitState?.['wei:lastDead']?.a === 1) {
        ctx.incomingMul = 0;
        return true;
      }
      return false;
    },

    // S3: 相邻存活 -> 受到攻击技能伤害后回复 1/3 最大体力并附加溢出量 26% 真实伤害
    afterHit(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
      const self = getSelf(ctx);
      const foe = getFoe(ctx);
      if (!self || self.hp <= 0 || !foe || !(ctx.dealt > 0)) return false;
      const side = ctx.side ?? ctx.state?.fighters?.indexOf(self) ?? -1;
      return triggerAdjacentAliveHealAndOverflow(
        self, foe, ctx.state, side,
        (who, amt) => healSafe(ctx, who, amt),
        ctx.damage,
        ctx.log,
      );
    },

    // S2: 自身非消逝阵亡时，为己方全部存活未消逝队友附加「黄金万象」
    onKo(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx) || !ctx.state) return false;
      const self = getSelf(ctx);
      if (!self || self.vanished) return false;
      const side = ctx.side ?? ctx.state.fighters?.indexOf(self) ?? -1;
      if (side < 0) return false;
      const round = getRound(ctx);
      const selfTs = ensureTraitState(self);
      selfTs['wei:goldenCountsAlive'] = { k: 'mark', a: 1, p: 0, l: 1, b: round, e: 0 };

      const team = Array.isArray(ctx.state.teams?.[side]) ? ctx.state.teams[side] : [];
      let blessed = 0;
      for (const m of team) {
        if (!m || m === self || m.hp <= 0 || m.vanished) continue;
        const mTs = ensureTraitState(m);
        mTs['wei:goldenWanxiang'] = { k: 'mark', a: 1, p: 0, l: 1, b: round, e: 0 };
        blessed += 1;
      }
      if (blessed > 0) {
        ctx.log?.(`${self.name} 阵亡为己方 ${blessed} 只存活精灵附加「黄金万象」`);
      }
      return blessed > 0;
    },
  },

  sideEffects: {
    // 190 (虚空之遗): {0} 回合内受到攻击消除对手全部能力提升 (boss 有效)
    190: {
      shape: 't',
      label: '受击消对手强化',
      skillEffect(c, a, h) {
        h.grantTurn(c.self, 190, a[0], { spec: { op: 'onHitClearUp' } });
        return true;
      },
    },

    // 412 (天辉圣印): 自身体力小于 1/{0} 时每次攻击不消耗 PP (boss 有效)
    412: {
      shape: 'f',
      label: '低血免耗PP',
      after(c, a) {
        if (c.slot && c.self.hp * a[0] < effectiveMaxHpOf(c.self) && (c.slot.maxPp ?? 0) > c.slot.pp) {
          c.slot.pp += 1;
          return true;
        }
        return false;
      },
    },

    // 1524 (自由之荣光): 技效时点将自身能力下降反馈给对手（遵守自身锁弱并校验目标实际降级）；成功回满，失败解自身弱 (boss 无效)
    1524: {
      shape: '',
      label: '弹弱成功回满失败解弱',
      skillEffect(c, _a, h) {
        if ((c.state?.boss ?? 0) !== 0 || !c.self?.stages) return false;
        const drops = [];
        for (const k of STAT_KEYS) {
          const val = c.self.stages[k] ?? 0;
          if (val < 0) drops.push([k, val]);
        }
        if (drops.length === 0) return false;
        if (hasLockStatDownOn(c.self)) {
          c.log?.(`${c.self.name} 的能力下降受锁定保护，无法反馈或解除`);
          return false;
        }
        clearStageSign(c.self, 'down');
        let reflectedAny = false;
        if (c.target && c.target.hp > 0 && !c.blocksStatDown?.(c.target)) {
          for (const [k, val] of drops) {
            if (c.canStage && c.canStage(c.target, val) === false) continue;
            const prev = c.target.stages?.[k] ?? 0;
            const after = addStage(c.target, k, val);
            if (after < prev) reflectedAny = true;
          }
        }
        if (reflectedAny) {
          const g = h.skillHeal(c, c.self, effectiveMaxHpOf(c.self));
          c.log?.(`${c.self.name} 反馈能力下降成功，恢复 ${g} 点体力`);
        } else {
          c.log?.(`${c.self.name} 反馈能力下降未触发，解除了自身能力下降状态`);
        }
        return true;
      },
    },

    // 1880 (向未来的祈愿): 吸取对手能力提升；成功下 {0} 回合攻伤 +{1}%，吸前对手无强化则下 {2} 回合先制 +{3} (boss 无效)
    1880: {
      shape: 'tptn',
      label: '吸强增伤或无强先制',
      skillEffect(c, a, h) {
        if ((c.state?.boss ?? 0) !== 0 || !c.self || !c.target) return false;
        const foeHadUp = hasStatUp(c.target);
        const took = takeFoeUp({ ...c, h });
        if (Object.keys(took).length > 0) {
          h.delayedAura(c, 1880, a[0], { op: 'outgoingMul', a: 1 + a[1] / 100, attacksOnly: true });
          return true;
        }
        if (!foeHadUp) {
          h.delayedAura(c, 1880, a[2], { op: 'priority', a: a[3] });
          return true;
        }
        return false;
      },
    },

    // 2228 (沙海之萌芽): {0} 回合内对手造成的固定伤害和百分比伤害减少 {1}%（绑对手，boss 无效）
    2228: {
      shape: 'tc',
      label: '绑对手减粉伤',
      skillEffect(c, a, h) {
        if ((c.state?.boss ?? 0) !== 0 || !c.target || c.target.hp <= 0) return false;
        h.grantTurn(c.target, 2228, a[0], {
          bind: 'foe',
          spec: { op: 'foePinkOutgoingReduce', pct: a[1] },
        });
        h.announceTurn(c, c.target, 2228, a[0]);
        return true;
      },
    },

    // 2488 (沙海之萌芽): 固有：上回合任意一方受过真实伤害时先制 +3、本系加成并以神灵系结算 (boss 无效)
    2488: {
      shape: '',
      hooks: ['priority', 'outgoing'],
      label: '上回合真伤先制+3转神灵',
      apply(c) {
        if ((c.state?.boss ?? 0) !== 0) return false;
        if ((c.state?.prevRoundTrueDmg ?? 0) > 0) {
          if (c.hook === 'priority') c.priorityAdd += 3;
          else { c.overrideMoveType = DIVINE_TYPE_ID; c.forceStab = true; }
          return true;
        }
        return false;
      },
    },

    // 2489 (白皑之纷争): 固有：对手处于异常状态时先制 +3、本系加成并以神灵系结算 (boss 无效)
    2489: {
      shape: '',
      hooks: ['priority', 'outgoing'],
      label: '敌有异常先制+3转神灵',
      apply(c) {
        if ((c.state?.boss ?? 0) !== 0) return false;
        if ((c.target?.statuses?.length ?? 0) > 0) {
          if (c.hook === 'priority') c.priorityAdd += 3;
          else { c.overrideMoveType = DIVINE_TYPE_ID; c.forceStab = true; }
          return true;
        }
        return false;
      },
    },

    // 2490 (乐园之初诞): 固有：此技能微弱对手时先制 +3、本系加成并以神灵系结算 (boss 无效)
    2490: {
      shape: '',
      hooks: ['priority', 'outgoing'],
      label: '微弱对手先制+3转神灵',
      apply(c) {
        if ((c.state?.boss ?? 0) !== 0) return false;
        if ((c.rawFactor ?? 1) < 1) {
          if (c.hook === 'priority') c.priorityAdd += 3;
          else { c.overrideMoveType = DIVINE_TYPE_ID; c.forceStab = true; }
          return true;
        }
        return false;
      },
    },

    // 2491 (自由之荣光): 固有：上回合被清除 PP 时先制 +3、本系加成并以神灵系结算 (boss 无效)
    2491: {
      shape: '',
      hooks: ['priority', 'outgoing'],
      label: '上回合清PP先制+3转神灵',
      apply(c) {
        if ((c.state?.boss ?? 0) !== 0) return false;
        if (c.self?.traitState?.['mark:ppCleared']?.b === (c.state?.round ?? 0) - 1) {
          if (c.hook === 'priority') c.priorityAdd += 3;
          else { c.overrideMoveType = DIVINE_TYPE_ID; c.forceStab = true; }
          return true;
        }
        return false;
      },
    },

    // 2492 (沙海之萌芽): 技效时点消除双方护盾与护罩；总额相等则绑对手 {0} 回合锁切 + 封属 (boss 无效)
    2492: {
      shape: 't',
      label: '双消盾罩等额锁切封属',
      skillEffect(c, a, h) {
        if ((c.state?.boss ?? 0) !== 0 || !c.self || !c.target) return false;
        const shieldCleared = (c.self.shield ?? 0) + (c.target.shield ?? 0);
        const barrierCleared = (c.self.barrier ?? 0) + (c.target.barrier ?? 0);
        breakShield(c.self, c.target, c);
        c.self.barrier = 0;
        breakShield(c.target, c.self, c);
        c.target.barrier = 0;
        if (shieldCleared === barrierCleared && c.target.hp > 0) {
          h.grantTurn(c.target, 2492, a[0], { bind: 'foe', spec: { op: 'switchBlock' } });
          h.grantTurn(c.target, 2492, a[0], { bind: 'foe', spec: { op: 'blockStatus', chance: 100 } });
          c.log?.(`${c.self.name} 消除护盾与护罩数额相等（${shieldCleared}），${c.target.name} ${a[0]} 回合内无法主动切换且属性技能无效`);
        }
        return true;
      },
    },

    // 2493 (自由之荣光): 恢复自身全技能 {0} PP，每恢复 {1} 点汲取 {2}×2^先制 真实伤害 (boss 无效)
    2493: {
      shape: 'nnnnnnn',
      label: '回PP并按先制翻倍汲取真伤',
      after(c, a) {
        if ((c.state?.boss ?? 0) !== 0 || !c.self) return false;
        let restored = 0;
        for (const sl of c.self.moves || []) {
          const cap = sl.maxPp ?? 5;
          const add = Math.min(a[0], Math.max(0, cap - sl.pp));
          sl.pp += add;
          restored += add;
        }
        if (restored > 0 && c.target && c.target.hp > 0) {
          const prioLvl = Math.max(0, Math.floor(c.actionPriority ?? c.strike?.actionPriority ?? c.move?.Priority ?? 0));
          const dmg = Math.floor(restored / Math.max(1, a[1])) * a[2] * (2 ** prioLvl);
          const td = c.damage(c.target, dmg, { channel: 'trueDamage', source: c.self });
          if (td > 0) healSafe(c, c.self, td);
          c.log?.(`${c.self.name} 恢复 ${restored} 点 PP，附加 ${td} 点真实伤害`);
        }
        return restored > 0;
      },
    },

    // 2494 (白皑之纷争): 上回合受攻伤附加 {0}×2^floor(攻/{2}) 冰({1})/神灵(223)系属性伤害；触发 2489 乘 1.5× 本系加成，支持 697 穿锁伤 (boss 无效)
    2494: {
      shape: 'nnnn',
      label: '上回合受击反打冰或神灵属伤',
      after(c, a) {
        if ((c.state?.boss ?? 0) !== 0 || !c.self || !c.target || c.target.hp <= 0) return false;
        const round = c.state?.round ?? 0;
        const { took, stat: attack } = getPrevRoundAttackInfo(c.self, round);
        if (!took || attack == null) return false;
        const toDivine = Boolean(c.move?.SideEffect?.includes(2489) && (c.target.statuses?.length ?? 0) > 0);
        const typeId = toDivine ? DIVINE_TYPE_ID : (a[1] || 9);
        const eff = c.effectiveness ? c.effectiveness(typeId, c.target.type) : 1;
        const stab = toDivine ? 1.5 : 1;
        const doublings = Math.floor(attack / Math.max(1, a[2])) * Math.max(1, a[3] || 1);
        const mult = 2 ** doublings;
        const dmg = Math.floor(a[0] * mult * eff * stab);
        const ignoreDamageCap = Boolean(
          c.ignoreDamageCap
          || c.strike?.ignoreDamageCap
          || c.move?.SideEffect?.includes(697),
        );
        const fd = dmg > 0
          ? applyChanneledDamage(c, c.target, dmg, 'attribute', {
              moveType: typeId,
              move: c.move ?? null,
              ignoreDamageCap,
            })
          : 0;
        const typeLabel = typeId === DIVINE_TYPE_ID ? '神灵' : (typeId === 9 ? '冰' : `系别${typeId}`);
        c.log?.(`${c.self.name} 附加 ${fd} 点${typeLabel}系伤害（克制 ×${eff}${toDivine ? ' · 本系 ×1.5' : ''}）`);
        return fd > 0;
      },
    },

    // 2495 (白皑之纷争): 技效时点：上回合未受攻伤（不被本回合后手受击覆盖）获得 {0}% 最大体力护盾与护罩 (boss 无效)
    2495: {
      shape: 'p',
      label: '上回合未受攻伤获盾罩',
      skillEffect(c, a) {
        if ((c.state?.boss ?? 0) !== 0 || !c.self || c.self.hp <= 0) return false;
        const round = c.state?.round ?? 0;
        const { took } = getPrevRoundAttackInfo(c.self, round);
        if (took) return false;
        const amt = Math.floor((effectiveMaxHpOf(c.self) * a[0]) / 100);
        if (!(amt > 0)) return false;
        c.addShield(c.self, amt);
        c.addBarrier(c.self, amt);
        c.log?.(`${c.self.name} 上回合未受到攻击伤害，获得 ${amt} 点护盾与护罩`);
        return true;
      },
    },

    // 2497 (白皑之纷争): 技效时点解除自身异常；若含当前在场登场次免所免异常，本场战斗己方永久免疫此异常 (boss 无效)
    2497: {
      shape: '',
      label: '解控并永久免疫登场曾免异常',
      skillEffect(c) {
        if ((c.state?.boss ?? 0) !== 0 || !c.self?.statuses?.length) return false;
        const entryImmId = c.self.traitState?.['wei:entryImmune']?.n
          ?? c.self.traitState?.['wei:previousImmune']?.n
          ?? null;
        const matched = entryImmId != null && c.self.statuses.some((s) => s.id === entryImmId);
        const removed = clearStatuses(c.self, c);
        if (!removed.length) return false;
        if (matched) {
          const side = c.side ?? c.state?.fighters?.indexOf(c.self) ?? -1;
          const team = (side >= 0 && Array.isArray(c.state?.teams?.[side])) ? c.state.teams[side] : [c.self];
          for (const m of team) {
            if (!m) continue;
            const ts = ensureTraitState(m);
            ts[`wei:immune:${entryImmId}`] = { k: 'mark', a: 1, l: 1, p: 0, b: 0, e: 0 };
          }
          const sName = STATUS_DEFS[entryImmId]?.name ?? `异常#${entryImmId}`;
          c.log?.(`${c.self.name} 解除了曾由登场效果免疫的「${sName}」，本场战斗己方永久免疫「${sName}」`);
        }
        c.log?.(`${c.self.name} 解除了自身全部异常状态`);
        return true;
      },
    },

    // 2498 (沙海之萌芽): 技效时点断回合；成功令对手烧伤/冻伤，每未触发 1 种当次攻击伤害 ×2（乘算）(boss 无效)
    2498: {
      shape: 'DDnn',
      label: '断回合烧冻未触发翻倍',
      skillEffect(c, a) {
        if ((c.state?.boss ?? 0) !== 0 || !c.self || !c.target || c.target.hp <= 0) return false;
        const res = c.clearRound(c.target);
        if (res.blocked || !(res.cleared > 0)) return false;
        let missed = 0;
        const s1 = eng(a[0]);
        if (!s1 || !putStatus(c, 'foe', s1, null)) missed += 1;
        const s2 = eng(a[1]);
        if (!s2 || !putStatus(c, 'foe', s2, null)) missed += 1;
        const doublings = Math.floor(missed / Math.max(1, a[2])) * Math.max(1, a[3] || 1);
        if (doublings > 0) {
          const mult = 2 ** doublings;
          const targetStrike = c.strike ?? c;
          if (!targetStrike.ampExtraMuls) targetStrike.ampExtraMuls = [];
          targetStrike.ampExtraMuls.push(mult);
          c.log?.(`${c.self.name} 断回合未触发 ${missed} 种异常，当次攻击伤害 ×${mult}`);
        }
        return true;
      },
    },

    // 2500 (向未来的祈愿): 固有：以自然(20)/光(12)/冰(9)/超能(10)/神灵(223)最优系别计算克制倍数 (boss 无效)
    2500: {
      shape: '',
      hooks: ['outgoing'],
      label: '五系最优克制',
      apply(c) {
        if ((c.state?.boss ?? 0) !== 0) return false;
        c.bestMoveTypes = [20, 12, 9, 10, DIVINE_TYPE_ID];
        return true;
      },
    },

    // 2501 (乐园之初诞): 技能无效/未命中时重新结算伤害，特攻每有 260 点威力翻倍 1 次 (boss 无效)
    2501: {
      shape: '',
      hooks: ['voided', 'miss'],
      label: '无效重算威力翻倍',
      apply(c) {
        if ((c.state?.boss ?? 0) !== 0 || !c.self) return false;
        const spAtk = Math.max(0, c.self.stats?.spAtk ?? 0);
        const basePower = Math.max(1, Number(c.move?.Power) || 50);
        c.retryPower = basePower * (2 ** Math.floor(spAtk / 260));
        c.log?.(`${c.self.name} 乐园之初诞以 ${c.retryPower} 威力重新结算`);
        return true;
      },
    },
  },
});

registerSpiritPlugin(weiershi4000);
