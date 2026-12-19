// Batch 7A (萨瑞卡 3637, 怒涛·沧岚 3740, 乌拉诺斯 4126, 龙琰 4712, 上古魔尊·库贝萨 3741) skill SideEffects (34 missing effects):
// 1154, 1351, 502, 581, 1194, 2262, 2098, 2263, 1399, 2264,
// 834, 67, 1395, 869, 810,
// 1794, 1441, 1762, 1348, 2255, 1185, 1212, 1139,
// 34, 479, 785, 1394, 1400, 2395, 1978, 2393, 2388, 2394, 1393.
import {clearFoeStatUps, clearStageSign, clearMoveSlotsPp, typeComponents, breakShield} from './ops.mjs';
import {engineStatusFromClient, STATUS_DEFS, CLIENT_STATUS_NAMES} from '../statuses.mjs';
import {putStatus, rollStatusChance, STATUS_LISTS} from './conditional-status.mjs';
import {takeFoeUp, reverseSelfDown} from './conditional-stage.mjs';
import {setFighterType} from '../kernel/type-pipeline.mjs';

export const META_BATCH7A_SHAPES = {
  // 共享 SE（原 Batch 7A；3740/4126/4712 专属已迁至 simulator/spirits/）
  1154: 'tnn',
  502: 'tf',
  581: 'n',
  1194: 't',
  2098: 'tnnn',
  1399: 'Dn',
  810: 'n',
  1794: 'fnn',
  1441: 'n',
  1185: 'f',
  1139: 'tDD',
  34: 'n',
  479: 'nnnn',
  785: '',
  1394: 'tn',
  1400: 'tpD',
  1978: 'pDf',
};

const eng = idx => engineStatusFromClient(idx);
const roll = (c, p) => c.random() * 100 < p;
export const RANDOM_STATUS_IDS = STATUS_LISTS[176].names
  .map(name => eng(CLIENT_STATUS_NAMES.indexOf(name)))
  .filter(Boolean);

function ensureTs(f) {
  if (!f.traitState) f.traitState = {};
  return f.traitState;
}

function sharesTypeComponent(aType, bType, data) {
  if (aType == null || bType == null) return false;
  if (aType === bType) return true;
  const types = data?.types ?? data;
  const ac = typeComponents(aType, types);
  const bc = typeComponents(bType, types);
  return ac.some(t => bc.includes(t));
}

export function countStatusSkillBlocks(fighter) {
  let n = 0;
  for (const e of fighter?.effects || []) {
    if (e.delay) continue;
    if (e.turns != null && e.turns <= 0) continue;
    if (e.hits != null && e.hits <= 0) continue;
    if (e.spec?.left != null && e.spec.left <= 0) continue;
    if (e.spec?.op === 'blockStatus' || e.spec?.op === 'kubesaRuneCurse') n++;
  }
  return n;
}

export function installRuneChainOrCurse(c, mult = 2) {
  const self = c.self;
  const hasCurseSoul = self?.traitState?.['kubesa:spellSeal']?.a === 1 || Boolean(self?.moves?.some(s => s.id === 29246));
  if (hasCurseSoul) {
    // 符文咒印 (effectDes:450 / signIcon:146): 3回合内，对手下1次属性技能无效，或对手使用攻击技能后受到等量真伤（含致死受击）；触发后消失
    self.effects = (self.effects || []).filter(e => e.spec?.op !== 'kubesaRuneCurse');
    c.grantTurn?.(self, 2394, 3, {spec: {op: 'kubesaRuneCurse', allowDead: true}});
    c.log?.(`${self.name} 获得 3 回合「符文咒印」`);
    return true;
  }
  c.grantTurn?.(self, 34, 1, {spec: {op: 'damageReflect', divisor: 1 / Math.max(1, mult)}});
  c.log?.(`${self.name} 本回合将所受攻击伤害的 ${mult} 倍反馈给对手`);
  return true;
}

export function buildMetaBatch7A(h) {
  const after = apply => ({hooks: ['afterAttack'], apply});
  const skillFx = apply => ({hooks: ['skillEffect'], apply});
  const prio = apply => ({hooks: ['priority'], apply});
  const pow = apply => ({hooks: ['power'], apply});
  const out = apply => ({hooks: ['outgoing'], apply});

  return {
    // 1154: {0}回合内使用技能附加{1}{2}，若自身体力低于对手则效果翻倍 (a[2]: 0=fixed, 1=percent)
    1154: after((c, a) => h.skillGate(c, 1154, a[0], {
      op: 'fixedAura', a: a[1], dbl: 'selfLower', channel: a[2] === 1 ? 'percent' : 'fixed',
    })),

    // 502: {0}回合内所有直接攻击都将降低对手1/{1}的HP
    502: after((c, a) => {
      h.grantTurn(c.self, 502, a[0], {spec: {op: 'directHitCutPct', frac: a[1]}});
      c.log(`${c.self.name} ${a[0]} 回合内直接攻击降低对手 1/${a[1]} 最大体力`);
      return true;
    }),

    // 581: 属性相同时，额外附加{0}点固定伤害
    581: after((c, a) => {
      if (!sharesTypeComponent(c.self.type, c.target.type, c.state?.data)) return false;
      const n = h.hurt(c, c.target, {fixed: a[0]}, 'fixed');
      c.log(`${c.self.name} 与对手属性相同，附加 ${n} 点固定伤害`);
      return n > 0;
    }),

    // 1194: 反转自身能力下降状态，反转成功则自身{0}回合内免疫能力下降状态
    1194: after((c, a) => {
      const flipped = Object.values(reverseSelfDown({...c, h})).some(Boolean);
      if (!flipped) return false;
      h.grantTurn(c.self, 47, a[0], {kind: 'round'});
      c.log(`${c.self.name} 反转成功，${a[0]} 回合内免疫能力下降状态`);
      return true;
    }),

    // 2098: 下{0}回合自身所有技能先制+{1}，自身先制等级大于{2}时提升为+{3}
    2098: after((c, a) => {
      h.turnAura(c, 2098, a[0], {op: 'priorityConditional', bonus: a[1], gt: a[2], boosted: a[3]});
      return true;
    }),

    // 1399: 消除对手回合类效果，消除成功则对手{0}，未触发则自身免疫下{1}次受到的异常状态
    1399: skillFx((c, a) => {
      const {cleared, blocked} = c.clearRound(c.target);
      if (!blocked && cleared > 0) {
        c.log(`${c.target.name} 回合类效果被消除`);
        const sid = eng(a[0]);
        if (sid && putStatus(c, 'foe', sid, null)) return true;
      }
      h.grantTurn(c.self, 1399, null, {hits: a[1], kind: 'round', spec: {op: 'blockStatusHits'}});
      c.log(`${c.self.name} ${!blocked && cleared > 0 ? '追加异常' : '断回合'}未触发，免疫下 ${a[1]} 次受到的异常状态`);
      return true;
    }),

    // 810: 每次命中对手后此技能威力下降{0}点
    810: {
      hooks: ['power', 'afterAttack'],
      apply(c, a) {
        const ts = ensureTs(c.self);
        const key = `skill:810:${c.move?.ID ?? 0}`;
        const rec = ts[key] ?? {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0};
        if (c.hook === 'power') {
          if (rec.n > 0) c.power = Math.max(0, c.power - rec.n * a[0]);
          return rec.n > 0;
        }
        rec.n += 1;
        ts[key] = rec;
        return true;
      },
    },

    // 1794: 技能无效时恢复自身最大体力的1/{0}且下{1}次受到的攻击伤害额外减少{2}%
    1794: {
      hooks: ['voided', 'miss'],
      apply(c, a) {
        const gained = h.skillHeal(c, c.self, Math.floor(c.self.maxHp / a[0]));
        h.grantTurn(c.self, 1794, null, {hits: a[1], spec: {op: 'incoming', kind: 'attack', pct: a[2], extra: true}});
        c.log(`${c.self.name} 技能未命中/无效，恢复 ${gained} 点体力且下 ${a[1]} 次受攻减伤 ${a[2]}%`);
        return true;
      },
    },

    // 1441: 解除自身能力下降状态，解除成功则使对手随机{0}个技能PP值归零
    1441: after((c, a) => {
      if (!clearStageSign(c.self, 'down')) return false;
      const avail = (c.target.moves || []).filter(m => m.pp > 0);
      const picked = [];
      for (let i = 0; i < a[0] && avail.length; i++) {
        picked.push(avail.splice(Math.floor(c.random() * avail.length), 1)[0]);
      }
      if (picked.length) clearMoveSlotsPp(c.target, picked, c);
      c.log(`${c.self.name} 解除能力下降，令对手 ${picked.length} 个技能 PP 归零`);
      return true;
    }),

    // 1185: 消耗自身当前体力的1/{0}并使对手受到等量百分比伤害
    1185: after((c, a) => {
      const spend = Math.floor(c.self.hp / a[0]);
      if (spend <= 0) return false;
      c.self.hp = Math.max(0, c.self.hp - spend);
      const n = h.hurt(c, c.target, {fixed: spend}, 'percent');
      c.log(`${c.self.name} 消耗 ${spend} 点体力，${c.target.name} 受到 ${n} 点百分比伤害`);
      return n > 0;
    }),

    // 1139: 消除敌我双方回合类效果并令双方{1}{0}回合，自身{2}状态解除后则恢复自身全部体力
    1139: skillFx((c, a) => {
      c.clearRound(c.self);
      c.clearRound(c.target);
      const sid = eng(a[1]);
      const watchId = eng(a[2]);
      if (sid) {
        putStatus(c, 'self', sid, a[0]);
        putStatus(c, 'foe', sid, a[0]);
      }
      if (watchId && c.self.statuses?.some(s => s.id === watchId)) {
        const ts = ensureTs(c.self);
        ts['longyan:cureWatch'] = {k: 'counter', a: watchId, p: 0, l: 0, b: 0, e: 0, n: 1};
      }
      c.log(`消除双方回合类效果并附加 ${STATUS_DEFS[sid]?.name || sid}`);
      return true;
    }),

    // 34: 将所受的伤害{0}倍反馈给对手 (若库贝萨携荒予咒缚则升级为符文咒印)
    34: after((c, a) => c.strike?.counterRewriteAmount > 0 ? true : installRuneChainOrCurse({
      self: c.self,
      grantTurn: (f, id, turns, opts) => h.grantTurn(f, id, turns, opts),
      log: c.log,
    }, a[0])),

    // 479: 损失自身{0}点体力，给对手造成{1}点固定伤害，若自身体力不足{2}则剩下{3}点体力
    479: after((c, a) => {
      if (c.self.hp < a[2]) c.self.hp = Math.min(c.self.hp, a[3]);
      else c.self.hp = Math.max(1, c.self.hp - a[0]);
      const n = h.hurt(c, c.target, {fixed: a[1]}, 'fixed');
      c.log(`${c.self.name} 自损体力，对 ${c.target.name} 造成 ${n} 点固定伤害`);
      return n > 0;
    }),

    // 785: 若自身攻击对手时克制关系为微弱则先制+2
    785: prio((c) => {
      if (![1, 2].includes(c.move?.Category) || !c.effectiveness) return false;
      const mult = c.effectiveness(c.move.Type, c.target.type);
      if (mult < 1) {
        c.priority += 2;
        return true;
      }
      return false;
    }),

    // 1394: {0}回合内对手使用属性技能则令对手随机附加{1}种异常状态
    1394: after((c, a) => {
      h.grantTurn(c.self, 1394, a[0], {spec: {op: 'onFoeStatusRandomStatus', count: a[1]}});
      c.log(`${c.self.name} ${a[0]} 回合内对手使用属性技能时随机附加 ${a[1]} 种异常`);
      return true;
    }),

    // 1400: {0}回合内自身回合类效果被消除后{1}%令对手{2}
    1400: after((c, a) => {
      h.grantTurn(c.self, 1400, a[0], {spec: {op: 'onRoundClearedStatus', chance: a[1], statusId: eng(a[2])}});
      c.log(`${c.self.name} ${a[0]} 回合内回合类效果被消除时 ${a[1]}% 令对手异常`);
      return true;
    }),

    // 1978: 消除对手能力提升状态，消除成功则{0}%令对手{1}，未触发则附加自身最大体力1/{2}的百分比伤害
    1978: skillFx((c, a) => {
      if (!clearFoeStatUps(c, c.target).changed) return false;
      c.log(`${c.target.name} 的能力提升被消除`);
      const sid = eng(a[1]);
      if (sid && rollStatusChance(c, a[0]) && putStatus(c, 'foe', sid, null)) return true;
      const n = h.hurt(c, c.target, {fixed: Math.floor(c.self.maxHp / a[2])}, 'percent');
      c.log(`${c.self.name} 追加异常未触发，附加 ${n} 点百分比伤害`);
      return n > 0;
    }),

  };
}
