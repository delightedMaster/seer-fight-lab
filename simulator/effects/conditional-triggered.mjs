// Batch 7: triggered effects (受击 / 对手出招触发 / 反弹) and status-move blocking (属性技能无效).
// Registered through conditional.mjs; `TRIGGERED_SHAPES` is pure data as in the other batch modules.
//
// Runtime state (read by engine.mjs through registry.mjs):
//   spec.op === 'blockStatus'      holder's status (Category 4) moves are 无效: the move is spent (PP) but nothing else
//                                  happens. spec.chance < 100 rolls per use; 100 never draws RNG.
//   spec.op === 'trigger'          holder-side aura { on, id, args, consume? }. `on` is when it fires:
//                                    'foeStatus' / 'foeAttack'  the foe's resolved status / attack move (after its effects)
//                                    'hit'                      the holder was attacked and is still alive (after the attack's
//                                                               effects; once per move, multi-hit counts all segments)
//                                  The action runs the effect's own `apply` again with ctx.hook === 'trigger'. Nothing is
//                                  rolled until the trigger actually fires. consume: the aura ends after one firing.
//   spec.op === 'statDownImmune'   holder ignores stat drops (checked by engine canApplyStageChange, like effect 47).
//
// Timing choices (not calibrated, see docs/traits.md): a missed move, or a status move cancelled by 失神 / 失明,
// does not fire 'foeStatus' / 'foeAttack' / 'hit'. Feeding effects (63 / 813 / 1192 / 1260) act on the user's afterAttack.
import {engineStatusFromClient, CLIENT_STATUS_NAMES} from '../statuses.mjs';
import {GAME_STAT_KEYS, clearStageSign} from './ops.mjs';
import {putStatus, rollStatusChance, STATUS_LISTS} from './conditional-status.mjs';
import {takeFoeUp} from './conditional-stage.mjs';

export const TRIGGERED_SHAPES = {
  // status-move block (restriction on the foe)
  478: 't', 695: 'tc', 781: 't', 980: '', 985: 't', 1019: 'nt', 936: 'cDt',
  // foe's move triggers
  469: 'tcD', 152: 'tcD', 703: 'tf', 764: 'tf', 526: 'tn', 806: 'tn', 861: 'tp', 1151: 'tn', 187: 'tf', 163: 't',
  // hit triggers (holder is attacked)
  535: 't', 406: 'tcn', 724: 'tcf', 775: 'tn', 1188: 'tDf', 1200: 'tcD', 1195: 'tcDn', 545: 'tnD',
  462: 'tn', 580: 'tp', 855: 'p',
  // stat drops fed back, and the stat-down immunity one can be granted
  63: '', 813: '', 1192: '', 1260: 't', 1030: 'D', 1359: 'd',
};

const roll = (c, p) => c.random() * 100 < p;
const eng = clientIndex => engineStatusFromClient(clientIndex);
// 163 uses the same list as 176 (烧伤、冻伤、中毒、麻痹、害怕、睡眠).
const RANDOM_STATUS_IDS = STATUS_LISTS[176].names.map(name => eng(CLIENT_STATUS_NAMES.indexOf(name)));
// Turn-stage vector in game order (atk, def, spAtk, spDef, spd, accuracy).
const DEF_SPDEF = [0, 1, 0, 1, 0, 0];

export function buildConditionalTriggered(h, {clearedRound}) {
  const defs = new Map();
  const def = (id, label, hooks, apply) => defs.set(id, {hooks, label, apply});

  // Aura counted from this round (施放当回合计入, as in batch 8): N rounds including the current one.
  const lasting = (c, holder, id, turns, spec, shown = holder) => {
    h.grantTurn(holder, id, turns, {spec});
    h.announceTurn(c, shown, id, turns);
    return true;
  };
  // 属性技能无效 is caster-bound (478 family): stored on the caster, read when the foe uses a status move.
  // Announced under the foe's name, as before.
  const block = (c, id, turns, chance) => lasting(c, c.self, id, turns, {op: 'blockStatus', chance, actsOn: 'foe'}, c.target);
  // Holder-side trigger aura. The grant half of a trigger effect lands here (on the user's afterAttack).
  const trigger = (c, id, on, a) => lasting(c, c.self, id, a[0], {op: 'trigger', on, id, args: a.slice()});
  // A trigger effect: the grant half runs on afterAttack, the action half when the aura fires (ctx.hook === 'trigger').
  const trig = (id, label, on, act) => def(id, label, ['afterAttack', 'trigger'], (c, a) => (c.hook === 'trigger' ? act(c, a) : trigger(c, id, on, a)));
  const heal = (c, holder, amount) => {
    const n = h.skillHeal(c, holder, amount);
    c.log(`${holder.name} 恢复 ${n} 点体力`);
    return n > 0;
  };
  const fixedTo = (c, target, amount) => {
    const n = h.hurt(c, target, {fixed: amount}, 'fixed');
    c.log(`${target.name} 受到 ${n} 点固定伤害`);
    return n > 0;
  };
  const pinkFoe = (c, amount) => {
    const n = h.applyPink(c, c.target, amount);
    c.log(`${c.target.name} 受到 ${n} 点百分比伤害`);
    return n > 0;
  };
  const drainFoe = (c, amount) => {
    const {removed, gained} = h.skillDrain(c, c.target, amount);
    h.logDrain(c, removed, gained);
    return removed > 0 || gained > 0;
  };

  // ---- status-move block (caster-bound): the foe's status (Category 4) moves are 无效 while the aura lives.
  def(478, '属性技能无效', ['afterAttack'], (c, a) => block(c, 478, a[0], 100));
  def(695, '属性技能概率无效', ['afterAttack'], (c, a) => block(c, 695, a[0], a[1]));
  // 781 clears the foe's round-class effects first (技效时，伤害前); the restriction applies only if that clear succeeded.
  def(781, '消除成功则属性技能无效', ['skillEffect'], (c, a) => (clearedRound(c) ? block(c, 781, a[0], 100) : false));
  def(980, '属性技能无效', ['afterAttack'], c => (c.movedFirst === true ? block(c, 980, 1, 100) : false));
  def(985, '属性技能无效', ['afterAttack'], (c, a) => {
    const got = takeFoeUp({...c, h});
    if (!Object.keys(got).length) return false;
    return h.delayedAura(c, 985, a[0], {op: 'blockStatus', chance: 100, actsOn: 'foe'}, c.self);
  });
  def(1019, '高伤害则属性技能无效', ['afterAttack'], (c, a) => (c.dealt > a[0] ? block(c, 1019, a[1], 100) : false));
  // 936: the status roll; if it does not apply (roll failed or immune), the restriction applies instead.
  def(936, '概率异常，未触发则属性技能无效', ['afterAttack'], (c, a) => {
    if (rollStatusChance(c, a[0]) && putStatus(c, 'foe', eng(a[1]))) return true;
    return block(c, 936, a[2], 100);
  });

  // ---- foe's move triggers: `c.self` is the holder, `c.target` is the foe that just moved.
  const foeStatusInflict = (c, a) => rollStatusChance(c, a[1]) && putStatus(c, 'foe', eng(a[2]));
  trig(469, '对手属性技能触发异常', 'foeStatus', foeStatusInflict);
  trig(152, '对方属性技能触发异常', 'foeStatus', foeStatusInflict);
  trig(703, '对手属性技能触发降体力', 'foeStatus', (c, a) => pinkFoe(c, c.target.maxHp / a[1]));
  trig(764, '对手攻击技能触发降体力', 'foeAttack', (c, a) => pinkFoe(c, c.target.maxHp / a[1]));
  trig(526, '对手属性技能触发固伤', 'foeStatus', (c, a) => fixedTo(c, c.target, a[1]));
  trig(861, '对手属性技能减PP', 'foeStatus', (c, a) => {
    let changed = false;
    for (const slot of c.target.moves || []) {
      const next = Math.max(0, slot.pp - a[1]);
      if (next !== slot.pp) { slot.pp = next; changed = true; }
    }
    if (changed) c.log(`${c.target.name} 的全部技能 PP 减少了 ${a[1]} 点`);
    return changed;
  });
  trig(806, '对手攻击技能触发全属性提升', 'foeAttack', (c, a) => h.buffAll(c, a[1], c.self));
  trig(1151, '对手攻击技能触发全属性提升', 'foeAttack', (c, a) => h.buffAll(c, a[1], c.self));
  trig(187, '对手属性技能触发回血', 'foeStatus', (c, a) => heal(c, c.self, c.self.maxHp / a[1]));
  trig(163, '对手属性技能触发随机异常', 'foeStatus', (c) => {
    const [pick] = h.pickSome(RANDOM_STATUS_IDS, 1, c.random);
    return putStatus(c, 'foe', pick);
  });

  // ---- hit triggers: `c.self` is the attacked holder, `c.target` is the attacker.
  trig(535, '受击防御特防提升', 'hit', c => h.applyStageVector(c, c.self, DEF_SPDEF));
  trig(406, '受击概率回血', 'hit', (c, a) => (roll(c, a[1]) ? heal(c, c.self, a[2]) : false));
  trig(724, '受击概率回1/N体力', 'hit', (c, a) => (roll(c, a[1]) ? heal(c, c.self, c.self.maxHp / a[2]) : false));
  trig(775, '受大伤害回满体力', 'hit', (c, a) => (c.dealt > a[1] ? heal(c, c.self, c.self.maxHp - c.self.hp) : false));
  // 1188 / 1200 / 1195: the status (or stat / clear) branch runs only when the one before it did not apply.
  // 1188 / 1200 additionally compensate when the foe attacks and misses (triggerOnMiss) or never lands an attack this round (fallbackOnNoHit).
  def(1188, '受击令对手异常，未触发则吸取', ['afterAttack', 'trigger'], (c, a) => {
    if (c.hook !== 'trigger') {
      h.grantTurn(c.self, 1188, a[0], {born: c.round, spec: {op: 'trigger', on: 'hit', id: 1188, args: a.slice(), triggerOnMiss: true, fallbackOnNoHit: true}});
      h.announceTurn(c, c.self, 1188, a[0]);
      return true;
    }
    if (c.triggerOn === 'attackMiss' || c.triggerOn === 'noHitEnd') {
      return drainFoe(c, c.target.maxHp / a[2]);
    }
    return putStatus(c, 'foe', eng(a[1])) ? true : drainFoe(c, c.target.maxHp / a[2]);
  });
  def(1200, '受击概率令对手异常，未触发则消除', ['afterAttack', 'trigger'], (c, a) => {
    if (c.hook !== 'trigger') {
      h.grantTurn(c.self, 1200, a[0], {born: c.round, spec: {op: 'trigger', on: 'hit', id: 1200, args: a.slice(), triggerOnMiss: true, fallbackOnNoHit: true}});
      h.announceTurn(c, c.self, 1200, a[0]);
      return true;
    }
    if (c.triggerOn === 'attackMiss' || c.triggerOn === 'noHitEnd') {
      return clearedRound(c);
    }
    return rollStatusChance(c, a[1]) && putStatus(c, 'foe', eng(a[2])) ? true : clearedRound(c);
  });
  trig(1195, '受击概率令对手异常，未触发则固伤', 'hit', (c, a) => (rollStatusChance(c, a[1]) && putStatus(c, 'foe', eng(a[2])) ? true : fixedTo(c, c.target, a[3])));
  trig(545, '受大伤害则令对手异常', 'hit', (c, a) => (c.dealt > a[1] ? putStatus(c, 'foe', eng(a[2])) : false));
  trig(462, '受攻击反弹固定伤害', 'hit', (c, a) => (c.dealt > 0 ? fixedTo(c, c.target, a[1]) : false));
  trig(580, '受伤害百分比反馈', 'hit', (c, a) => {
    const amount = Math.floor(c.dealt * a[1] / 100);
    return c.dealt > 0 && amount > 0 ? fixedTo(c, c.target, amount) : false;
  });
  // 855: the next hit that deals damage is reflected once as true damage (even on lethal hits), then consumed.
  def(855, '下次受伤害反馈', ['afterAttack', 'trigger'], (c, a) => {
    if (c.hook !== 'trigger') {
      h.grantTurn(c.self, 855, null, {spec: {op: 'trigger', on: 'hit', id: 855, args: a.slice(), consume: true, allowDead: true}});
      c.log(`${c.self.name} 将下次受到的伤害 ${a[0]}% 反馈给对手`);
      return true;
    }
    if (!(c.dealt > 0)) return false;
    const amount = Math.floor(c.dealt * a[0] / 100);
    if (amount > 0 && c.target?.hp > 0) {
      const dealt = c.damage(c.target, amount, {channel: 'trueDamage', source: c.self});
      c.log(`${c.target.name} 受到 ${dealt} 点反射真实伤害`);
    }
    return true;
  });

  // ---- stat drops fed back (self -> foe), on the user's afterAttack. Success = the foe actually took a drop;
  // then the user's drops are removed. 813 doubles the fed drops (the foe's stage still clamps at -6).
  const feed = (c, mult) => {
    const negative = GAME_STAT_KEYS.map(key => Math.min(0, c.self.stages[key]));
    const fed = negative.some(v => v < 0) && h.applyStageVector(c, c.target, negative.map(v => v * mult));
    return {fed, negative};
  };
  const clearSelfDrops = (c, negative) => h.applyStageVector(c, c.self, negative.map(v => -v));
  def(63, '能力下降反馈给对手', ['afterAttack'], c => {
    const {fed, negative} = feed(c, 1);
    if (fed) clearSelfDrops(c, negative);
    return fed;
  });
  def(813, '能力下降双倍反馈给对手', ['afterAttack'], c => {
    const {fed, negative} = feed(c, 2);
    if (fed) clearSelfDrops(c, negative);
    return fed;
  });
  def(1192, '反馈能力下降，失败则解除', ['afterAttack'], c => {
    const {fed, negative} = feed(c, 1);
    if (fed) return true;
    return clearSelfDrops(c, negative);
  });
  def(1260, '双倍反馈能力下降，成功则免疫能力下降', ['afterAttack'], (c, a) => {
    const {fed, negative} = feed(c, 2);
    if (!fed) return false;
    clearSelfDrops(c, negative);
    return lasting(c, c.self, 1260, a[0], {op: 'statDownImmune'});
  });
  def(1030, '能力下降反馈并施加异常', ['afterAttack'], (c, a) => {
    const {fed, negative} = feed(c, 1);
    if (!fed) return false;
    clearSelfDrops(c, negative);
    return putStatus(c, 'foe', eng(a[0]));
  });
  def(1359, '能力下降反馈给对手，成功则全属性提升，失败则解除', ['afterAttack'], (c, a) => {
    const negative = GAME_STAT_KEYS.map(key => Math.min(0, c.self.stages[key]));
    if (!negative.some(v => v < 0)) return false;
    const fed = c.target?.hp > 0 && h.applyStageVector(c, c.target, negative);
    clearStageSign(c.self, 'down');
    if (fed) {
      h.buffAll(c, a[0], c.self);
      return true;
    }
    c.log(`${c.self.name} 反馈能力下降失败，解除自身能力下降状态`);
    return true;
  });

  return defs;
}
