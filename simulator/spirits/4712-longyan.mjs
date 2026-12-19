/**
 * Single-File Autonomous Spirit Plugin: #4712 龙琰 (effectIcon:1914)
 *
 * Self-contained module owning 4712's:
 *   - Soul matching (`虐龙古咒` + `冥龙之契`, boss无效) & 4 timing primitives:
 *       `longyanBattleStart`, `longyanEntry`, `longyanTurnStart`, `longyanTurnEnd`
 *   - RuleCenter hooks:
 *       `ON_BEFORE_STATUS_SKILL` -> `runLongyanCurse` (odd: clearRound + 250 龙系 attribute; even: clearFoeStatUps + 250 邪灵系 attribute)
 *       `IGNORE_SHIELD_OUTGOING` -> `longyanIgnoresShield` (冥龙之契 for ally 4373 龙焉)
 *   - Scoped stay state (`longyan:statusUsed`, `longyan:prevHp`, `longyan:healEnd`, `longyan:cureWatch`)
 *     + `onLeave` cleanup of `_nextSkillNegated` (fixes SE#2255 M1-1 switch-out residue)
 *   - Exclusive skill SideEffects ONLY (4): `1762`, `1348`, `2255`, `1212`
 *     (shared SEs `1794`, `1441`, `1139` remain in `effects/meta-batch7a.mjs`)
 */
import {
  RULE_CHANNELS,
  defineSpirit,
  registerSpiritPlugin,
  ensureTraitState,
  fighterSide,
  isPvpBattle,
  effectiveMaxHpOf,
  setFighterType,
  applyTypedSoulDamage,
} from '../kernel/index.mjs';
import { clearFoeStatUps, typeComponents } from '../effects/ops.mjs';
import { engineStatusFromClient } from '../statuses.mjs';
import { putStatus, rollStatusChance } from '../effects/conditional-status.mjs';

const LONGYAN_ID = 4712;
const LONGYAN_SOUL_ID = 'effectIcon:1914';
const LONGYAN_PARTNER_ID = 4373; // 龙焉
const DRAGON_TYPE_ID = 15;
const EVIL_TYPE_ID = 19;

const eng = (idx) => engineStatusFromClient(idx);

function sharesTypeComponent(aType, bType, data) {
  if (aType == null || bType == null) return false;
  if (aType === bType) return true;
  const types = data?.types ?? data;
  const ac = typeComponents(aType, types);
  const bc = typeComponents(bType, types);
  return ac.some((t) => bc.includes(t));
}

/** 冥龙之契：若队内龙琰与 4373 龙焉缔结契约，则龙焉攻击技能无视对手护盾。 */
export function longyanIgnoresShield(fighter) {
  return fighter?.monsterId === LONGYAN_PARTNER_ID && (fighter?.traitState?.['longyan:minglong']?.n ?? 0) > 0;
}

/**
 * 龙琰 (4712 / 1914) 虐龙古咒：
 * 每使用第奇数/偶数次属性技时（未无效/未失手后），消除对手回合类/能力提升并附 250 龙/邪灵系属性伤害。
 *
 * - S2 (伤害通道)：`applyTypedSoulDamage` 走 `channel: 'attribute'`（无视粉抗、护盾、免粉，按克制倍率结算）。
 * - S2 (消强守卫)：偶数次走 `clearFoeStatUps`（遵循 `blocksClearStatUp` 与锁强守卫，并按需触发 `onStatUpCleared`）。
 */
export function runLongyanCurse(self, target, move, state, ctx, { applyDamage = true, onStatUpCleared = null } = {}) {
  if (!self || self.monsterId !== LONGYAN_ID || self.soul?.id !== LONGYAN_SOUL_ID) return false;
  if (Number(move?.Category) !== 4 || !isPvpBattle(state) || self.hp <= 0) return false;
  const ts = ensureTraitState(self);
  const cntRec = ts['longyan:statusUsed'] ?? { k: 'counter', a: 0, p: 0, l: 0, b: 0, e: 0, n: 0 };
  cntRec.n += 1;
  ts['longyan:statusUsed'] = cntRec;
  if (cntRec.n % 2 === 1) {
    if (target?.hp > 0) ctx?.clearRound?.(target);
    if (applyDamage && target?.hp > 0) applyTypedSoulDamage(ctx, target, 250, DRAGON_TYPE_ID, '虐龙古咒·龙');
  } else {
    if (target?.hp > 0 && clearFoeStatUps(ctx, target, { notifyAuras: !onStatUpCleared }).changed) {
      onStatUpCleared?.();
    }
    if (applyDamage && target?.hp > 0) applyTypedSoulDamage(ctx, target, 250, EVIL_TYPE_ID, '虐龙古咒·邪灵');
  }
  return true;
}

export const longyan4712 = defineSpirit({
  id: LONGYAN_ID,
  slug: 'longyan',
  name: '龙琰',
  soulId: LONGYAN_SOUL_ID,
  coreMoveIds: [28937, 28933, 28934, 28935, 37741, 28936],
  soulMatch: (text) => typeof text === 'string' && text.includes('虐龙古咒') && text.includes('冥龙之契'),
  families: ['meta-longyan-1914'],
  assumptions: [
    '龙琰（1914）：登场重置虐龙古咒(奇数次属性技对敌造成250龙系属性伤害并清回合，偶数次造成250邪灵系属性伤害并消强)；回合初体力未高于上回合初(非首回合)则本回合免控且回合末回1/3体力；战始若队中有龙焉(4373)则龙焉全属性面板+70且攻击无视护盾',
  ],

  state: {
    stay: ['longyan:statusUsed', 'longyan:prevHp', 'longyan:healEnd', 'longyan:cureWatch'],
    onLeave(f) {
      // M1-1 (SE#2255): 次数龙威绑定于被命中目标，目标自身离场/阵亡时清除残余，
      // 龙琰先切走时不会影响目标身上的 _nextSkillNegated。
      if (f?._nextSkillNegated) delete f._nextSkillNegated;
    },
  },

  rules: {
    [RULE_CHANNELS.ON_BEFORE_STATUS_SKILL]: {
      priority: 30,
      fn({ state, self, target, move, ctx, applyDamage = true, onStatUpCleared = null }) {
        return runLongyanCurse(self, target, move, state, ctx, { applyDamage, onStatUpCleared });
      },
    },
    [RULE_CHANNELS.IGNORE_SHIELD_OUTGOING]: {
      priority: 30,
      fn({ attacker }) {
        return longyanIgnoresShield(attacker);
      },
    },
  },

  soulRules: [
    { hook: 'onBattleStart', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'longyanBattleStart' }] },
    { hook: 'onEntry', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'longyanEntry' }] },
    { hook: 'turnStart', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'longyanTurnStart' }] },
    { hook: 'turnEnd', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'longyanTurnEnd' }] },
  ],

  primitives: {
    longyanBattleStart(_node, ctx) {
      if (ctx.approx || !isPvpBattle(ctx.state)) return false;
      const side = ctx.side >= 0 ? ctx.side : fighterSide(ctx.state, ctx.self);
      if (side < 0 || !ctx.state?.teams?.[side]) return false;
      const partners = ctx.state.teams[side].filter((m) => m && m.monsterId === LONGYAN_PARTNER_ID);
      if (!partners.length) return false;
      let applied = false;
      for (const f of partners) {
        const ts = ensureTraitState(f);
        if (ts['longyan:minglong']?.n === 1) continue;
        const oldMax = f.maxHp;
        f.maxHp += 70;
        f.hp = Math.round((f.hp * f.maxHp) / Math.max(1, oldMax));
        for (const k of ['atk', 'def', 'spAtk', 'spDef', 'spd']) {
          f.stats[k] = (f.stats[k] ?? 0) + 70;
        }
        ts['longyan:minglong'] = { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 1 };
        ctx.log?.(`${ctx.self.name} 与 ${f.name} 缔结「冥龙之契」，${f.name} 全面板 +70 且攻击无视护盾`);
        applied = true;
      }
      return applied;
    },

    longyanEntry(_node, ctx) {
      if (ctx.approx || !isPvpBattle(ctx.state)) return false;
      const ts = ensureTraitState(ctx.self);
      ts['longyan:statusUsed'] = { k: 'counter', a: 0, p: 0, l: 0, b: 0, e: 0, n: 0 };
      delete ts['longyan:prevHp'];
      delete ts['longyan:healEnd'];
      ctx.log?.(`${ctx.self.name} 触发「虐龙古咒」`);
      return true;
    },

    longyanTurnStart(_node, ctx) {
      if (ctx.approx || !isPvpBattle(ctx.state) || ctx.self.hp <= 0) return false;
      const ts = ensureTraitState(ctx.self);
      const prev = ts['longyan:prevHp'];
      const triggered = Boolean(prev && ctx.self.hp <= prev.a);
      if (triggered) {
        ctx.self.effects.push({
          id: 48, kind: 'round', turns: 1, hits: null, shield: null, bind: 'self', origin: 'soul',
        });
        ts['longyan:healEnd'] = { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: ctx.state?.round ?? 0, n: 1 };
        ctx.log?.(`${ctx.self.name} 体力未高于上回合初，本回合免疫异常且回合结束恢复 1/3 体力`);
      } else {
        delete ts['longyan:healEnd'];
      }
      ts['longyan:prevHp'] = { k: 'counter', a: ctx.self.hp, p: 0, l: 0, b: 0, e: ctx.state?.round ?? 0, n: 1 };
      return triggered;
    },

    longyanTurnEnd(_node, ctx) {
      if (ctx.approx || !isPvpBattle(ctx.state) || ctx.self.hp <= 0) return false;
      const rec = ctx.self.traitState?.['longyan:healEnd'];
      if (!rec || rec.e !== ctx.state?.round || rec.n !== 1) return false;
      const gained = ctx.heal?.(ctx.self, Math.floor(effectiveMaxHpOf(ctx.self) / 3)) ?? 0;
      ctx.log?.(`${ctx.self.name} 魂印回合结束恢复 ${gained} 点体力`);
      return gained > 0;
    },
  },

  sideEffects: {
    // 1762: 出手时若自身体力低于对手则{0}%令对手{1}，未触发则令自身下回合所有技能先制+{2}
    1762: {
      shape: 'pDn',
      after(c, a) {
        if (c.target && c.target.hp > 0 && c.self.hp < c.target.hp && rollStatusChance(c, a[0])) {
          const sid = eng(a[1]);
          if (sid && putStatus(c, 'foe', sid, null)) return true;
        }
        c.self.nextPriority = (c.self.nextPriority ?? 0) + a[2];
        c.log?.(`${c.self.name} 下回合所有技能先制 +${a[2]}`);
        return true;
      },
    },

    // 1348: {0}回合内若对手使用属性技能则随机附加{1}种异常状态，未触发则消除对手回合类效果
    1348: {
      shape: 'tn',
      after(c, a, h) {
        h.grantTurn(c.self, 1348, a[0], { spec: { op: 'onFoeStatusRandomStatusOrClear', count: a[1] } });
        c.log?.(`${c.self.name} ${a[0]} 回合内对手使用属性技能时随机附加 ${a[1]} 种异常，未触发则消回合`);
        return true;
      },
    },

    // 2255: 将对手的系别变为{0}系，若对手的系别中带有{0}系则对手下次使用的技能无效
    2255: {
      shape: 'n',
      after(c, a) {
        if (!c.target || c.target.hp <= 0) return false;
        const hadType = sharesTypeComponent(c.target.type, a[0], c.state?.data);
        const shiftRes = setFighterType(c.state, c.target, a[0], { source: c.self, temp: true, log: c.log });
        if (!shiftRes.blocked) {
          c.log?.(`${c.target.name} 的属性变为系别 ${a[0]}`);
        }
        if (hadType) {
          c.target._nextSkillNegated = true;
          c.log?.(`${c.target.name} 原带该系别，下次使用的技能无效`);
        }
        return true;
      },
    },

    // 1212: 消耗自身全部体力，使己方下只出战精灵令对手下{0}次使用的攻击技能无效且{1}回合内造成的攻击伤害额外提升{2}%
    1212: {
      shape: 'ntn',
      after(c, a) {
        if (c.self && c.self.hp > 0) {
          c.self.sacrificed = true;
          const hpBefore = c.self.hp;
          if (typeof c.damage === 'function') {
            c.damage(c.self, hpBefore, { channel: 'direct', source: c.self, ignoreDamageCap: true });
          } else {
            c.self.hp = 0;
          }
        }
        const side = c.side != null && c.side >= 0 ? c.side : fighterSide(c.state, c.self);
        if (side >= 0 && c.state?.sideState?.[side]) {
          const ss = c.state.sideState[side];
          ss.nextAllyNegateFoeAtkHits = Math.max(ss.nextAllyNegateFoeAtkHits ?? 0, a[0]);
          ss.nextAllyExtraAmp = { turns: a[1], pct: a[2] };
        }
        c.log?.(`${c.self.name} 消耗全部体力退场，己方下只出战精灵获攻击无效护持与 ${a[1]} 回合 +${a[2]}% 伤害`);
        return true;
      },
    },
  },
});

registerSpiritPlugin(longyan4712, { replace: true });
