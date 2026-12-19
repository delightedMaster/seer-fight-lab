// Meta Top 20 Batch 1B shared skill SideEffects & shield-break handler
// (3311/3586/3524 exclusive SEs migrated to spirits/3311-shengguang-lingshen.mjs, spirits/3586-inkalos.mjs, spirits/3524-qiaolienide.mjs).
import {RULE_CHANNELS, registerRule} from '../kernel/rule-center.mjs';
import {
  STAT_KEYS, hasStatUp, drainFrom, isBenchActive, registerShieldBreakHandler,
} from './ops.mjs';
import {engineStatusFromClient} from '../statuses.mjs';
import {putStatus, rollStatusChance} from './conditional-status.mjs';
import {takeFoeUp} from './conditional-stage.mjs';
import {procStatUpClearedAuras} from './meta-batch1.mjs';

export const META_BATCH1B_SHAPES = {
  // 共享 SE（3586/3311/3524 专属 SE 已迁至各自独立插件）
  922: 't',
  1751: 'nncD',
  1756: 'cDn',
  2603: '',
  1307: 'n',
  1128: 'n',
  2171: 'n',
  2327: 'fD',
  872: 't',
};

const eng = idx => engineStatusFromClient(idx);

/** Fired when shield hits 0 from > 0 (effect 1751, 1752, and 混沌地王莱茵哈特 1985). */
export function procShieldBreakAuras(fighter, foe, ctx) {
  if (!fighter) return false;
  let fired = false;
  // 混沌地王莱茵哈特 (3516) 魂印：护盾被击破附 1/3 粉伤 + 下次受攻-50%
  if (fighter.monsterId === 3516 && fighter.hp > 0 && (ctx.state?.boss ?? 0) === 0) {
    const dealt = (foe && foe.hp > 0)
      ? ctx.damage(foe, ctx.applyPink(foe, Math.floor(foe.maxHp / 3)), {channel: 'percent', source: fighter})
      : 0;
    fighter.effects.push({
      id: 1985, kind: 'turn', turns: null, hits: 1, shield: null, bind: 'self', origin: 'soul',
      spec: {op: 'incoming', kind: 'attack', pct: 50},
    });
    ctx.log?.(`${fighter.name} 护盾被击破，附加 ${dealt} 点百分比伤害且下次受攻减伤 50%`);
    fired = true;
  }
  if (!foe || foe.hp <= 0 || !fighter.effects?.length) return fired;
  const drainBreaks = fighter.effects.filter(e => !e.delay && e.spec?.op === 'onShieldBreakDrainPp');
  if (drainBreaks.length) {
    fighter.effects = fighter.effects.filter(e => e.spec?.op !== 'onShieldBreakDrainPp');
    for (const fx of drainBreaks) {
      const {removed: lost} = drainFrom({...ctx, self: fighter}, foe, fx.spec.drain, 'fixed');
      const avail = (foe.moves || []).filter(m => m.pp > 0);
      for (let i = 0; i < fx.spec.ppZero && avail.length; i++) {
        const j = Math.floor(ctx.random() * avail.length);
        avail.splice(j, 1)[0].pp = 0;
      }
      ctx.log?.(`${fighter.name} 护盾消失，吸取 ${lost} 体力并令对手随机 ${fx.spec.ppZero} 技能 PP 归零`);
      fired = true;
    }
  }
  const matching = fighter.effects.filter(e => !e.delay && e.spec?.op === 'onShieldBreak');
  if (!matching.length) return fired;
  fighter.effects = fighter.effects.filter(e => e.spec?.op !== 'onShieldBreak');
  for (const fx of matching) {
    const {fixed, chance, statusId} = fx.spec;
    if (fixed > 0) {
      const dealt = ctx.damage(foe, ctx.applyPink(foe, fixed), {channel: 'fixed', source: fighter});
      ctx.log(`${fighter.name} 的护盾消失，对 ${foe.name} 造成 ${dealt} 点固定伤害`);
      fired = true;
    }
    if (statusId != null && foe.hp > 0 && rollStatusChance(ctx, chance, {attacker: fighter, victim: foe})) {
      putStatus({...ctx, self: fighter, target: foe}, 'foe', statusId);
      fired = true;
    }
  }
  return fired;
}

registerShieldBreakHandler(procShieldBreakAuras);

export function buildMetaBatch1B(h) {
  const defs = new Map();
  const def = (id, label, hooks, apply, extra = {}) => defs.set(id, {hooks, label, apply, ...extra});

  def(922, 'N回合内每回合结束后解除并反馈自身能力下降', ['afterAttack'], (c, a) => {
    h.grantTurn(c.self, 922, a[0], {spec: {op: 'turnEndReflectDown'}});
    h.announceTurn(c, c.self, 922, a[0]);
    return true;
  });

  def(1751, '获得护盾，护盾消失时造成固定伤害并概率异常', ['afterAttack'], (c, a) => {
    c.addShield(c.self, a[0]);
    c.self.effects.push({
      id: 1751, kind: 'turn', turns: null, hits: null, shield: null, bind: 'self', countBased: true,
      spec: {op: 'onShieldBreak', fixed: a[1], chance: a[2], statusId: eng(a[3])},
    });
    return true;
  });

  // 1756 (3311/4761 共享，Gap Audit L244): 消除回合类成功则概率异常，未触发（含对手无回合类或异常失败）则令对手下 N 次属性技能无效
  def(1756, '消除回合类效果，成功概率异常，否则下N次对手属性技能无效', ['skillEffect'], (c, a) => {
    const {cleared} = c.clearRound(c.target);
    if (cleared > 0 && rollStatusChance(c, a[0]) && putStatus(c, 'foe', eng(a[1]))) return true;
    h.grantTurn(c.self, 1756, null, {countBased: true, spec: {op: 'blockStatus', chance: 100, actsOn: 'foe', left: a[2]}});
    c.log(`${c.target.name} 下 ${a[2]} 次属性技能无效`);
    return true;
  });

  def(2603, '神灵系时技能转化为神灵系且无视对手先制', ['power'], () => true);

  def(1307, '未击败对手则回复己方所有不在场精灵体力', ['afterAttack', 'unbeatenEnd'], (c, a) => {
    if (c.hook === 'afterAttack') return h.scheduleUnbeaten(c, 1307, a, 'noko');
    if (c.target.hp <= 0) return false;
    let healedCount = 0;
    const side = c.side ?? c.state?.fighters?.indexOf(c.self);
    const team = side >= 0 ? c.state?.teams?.[side] : null;
    if (Array.isArray(team)) {
      for (const mate of team) {
        if (!isBenchActive(mate) || mate === c.self) continue;
        const before = mate.hp;
        mate.hp = Math.min(mate.maxHp, mate.hp + a[0]);
        if (mate.hp > before) healedCount++;
      }
    }
    c.log(`未击败对手，己方后排精灵恢复 ${a[0]} 点体力${healedCount > 0 ? `（${healedCount} 只队友受益）` : ''}`);
    return true;
  });

  def(1128, '击败对手则令对手下N次攻击技能无效', ['afterAttack', 'unbeatenEnd'], (c, a) => {
    if (c.hook === 'afterAttack') return h.scheduleUnbeaten(c, 1128, a, 'ko');
    if (!(c.targetHpBefore > 0 && c.target.hp <= 0)) return false;
    h.grantTurn(c.self, 1128, null, {countBased: true, spec: {op: 'blockAttack', chance: 100, actsOn: 'foe', left: a[0]}});
    c.log(`击败对手，对方下 ${a[0]} 次攻击技能无效`);
    return true;
  });

  def(2171, '自身每1级能力下降吸取固定体力，对手强化时翻倍', ['afterAttack'], (c, a) => {
    let downLevels = 0;
    for (const k of STAT_KEYS) if (c.self.stages[k] < 0) downLevels += -c.self.stages[k];
    if (!downLevels) return false;
    const foeHadUp = Boolean(c.foeHadStatUpBeforeSkill || hasStatUp(c.target));
    const mult = foeHadUp ? 2 : 1;
    const {removed, gained} = h.skillDrain(c, c.target, downLevels * a[0] * mult, 'fixed');
    h.logDrain(c, removed, gained);
    return removed > 0 || gained > 0;
  });

  def(2327, '无视对手能力提升，成功则吸取1/N体力且未满血令对手异常', ['afterAttack'], (c, a) => {
    if (!Boolean(c.foeHadStatUpBeforeSkill || hasStatUp(c.target))) return false;
    const {removed, gained} = h.skillDrain(c, c.target, Math.floor(c.target.maxHp / a[0]));
    h.logDrain(c, removed, gained);
    if (c.self.hp < c.self.maxHp) putStatus(c, 'foe', eng(a[1]));
    return true;
  });

  def(872, '吸取对手能力提升，成功则N回合内对手属性技能无效', ['afterAttack'], (c, a) => {
    const got = takeFoeUp({...c, h});
    const count = Object.keys(got).length;
    if (!count) return false;
    procStatUpClearedAuras(c.target, c.self, count, c);
    h.grantTurn(c.self, 872, a[0], {spec: {op: 'blockStatus', chance: 100, actsOn: 'foe'}});
    h.announceTurn(c, c.target, 872, a[0]);
    return true;
  });

  return defs;
}

registerRule(RULE_CHANNELS.IGNORE_FOE_PRIORITY, 'b1:effect2603',
  ({ self, move }) => Boolean(move?.SideEffect?.includes(2603) && self?.type === 223),
  { priority: 20 });
