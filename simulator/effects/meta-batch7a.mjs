// Batch 7A (萨瑞卡 3637, 怒涛·沧岚 3740, 乌拉诺斯 4126, 龙琰 4712, 上古魔尊·库贝萨 3741) skill SideEffects (34 missing effects):
// 1154, 1351, 502, 581, 1194, 2262, 2098, 2263, 1399, 2264,
// 834, 67, 1395, 869, 810,
// 1794, 1441, 1762, 1348, 2255, 1185, 1212, 1139,
// 34, 479, 785, 1394, 1400, 2395, 1978, 2393, 2388, 2394, 1393.
import {clearStageSign, clearMoveSlotsPp, typeComponents} from './ops.mjs';
import {engineStatusFromClient, STATUS_DEFS, CLIENT_STATUS_NAMES} from '../statuses.mjs';
import {putStatus, rollStatusChance, STATUS_LISTS} from './conditional-status.mjs';
import {takeFoeUp, reverseSelfDown} from './conditional-stage.mjs';

export const META_BATCH7A_SHAPES = {
  // 萨瑞卡 (3637)
  1154: 'tnn',
  1351: 'nn',
  502: 'tf',
  // 怒涛·沧岚 (3740)
  581: 'n',
  1194: 't',
  2262: '',
  2098: 'tnnn',
  2263: 'n',
  1399: 'Dn',
  2264: 'p',
  // 乌拉诺斯 (4126)
  834: 'tt',
  67: 'f',
  869: 'ppp',
  810: 'n',
  // 龙琰 (4712)
  1794: 'fnn',
  1441: 'n',
  1762: 'pDn',
  1348: 'tn',
  2255: 'n',
  1185: 'f',
  1212: 'ntn',
  1139: 'tDD',
  // 上古魔尊·库贝萨 (3741)
  34: 'n',
  479: 'nnnn',
  785: '',
  1394: 'tn',
  1400: 'tpD',
  2395: '',
  1978: 'pDf',
  2393: 'tp',
  2388: 'ppn',
  2394: '',
  1393: 'tnnf',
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
  const hasCurseSoul = self?.monsterId === 3741
    && (self.traitState?.['kubesa:spellSeal']?.a === 1 || self.moves?.some(s => s.id === 29246));
  if (hasCurseSoul) {
    // 符文咒印 (effectDes:450 / signIcon:146): 3回合内，对手下1次属性技能无效，或对手使用攻击技能后受到等量真伤；触发后消失
    self.effects = (self.effects || []).filter(e => e.spec?.op !== 'kubesaRuneCurse');
    c.grantTurn?.(self, 2394, 3, {spec: {op: 'kubesaRuneCurse'}});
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

    // 1351: 获得{0}点护罩，护罩消失时使对手下{1}次攻击技能无效
    1351: after((c, a) => {
      c.addBarrier(c.self, a[0]);
      c.self.effects.push({
        id: 1351, kind: 'turn', turns: null, hits: null, shield: null, bind: 'self',
        spec: {op: 'onBarrierBreakBlock', hits: a[1]},
      });
      return true;
    }),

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

    // 2262: 对手的蚀砚之泪滴数高于自身的永恒之水道数时获得道数等同于蚀砚之泪滴数的永恒之水
    2262: after((c) => {
      const tears = Math.max(0, c.target.traitState?.['canglan:shiyanTear']?.n ?? 0);
      const ts = ensureTs(c.self);
      const cur = ts['canglan:eternalWater']?.n ?? 0;
      if (tears <= cur) return false;
      ts['canglan:eternalWater'] = {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: Math.min(8, tears)};
      c.log(`${c.self.name} 永恒之水提升至 ${Math.min(8, tears)} 道`);
      return true;
    }),

    // 2098: 下{0}回合自身所有技能先制+{1}，自身先制等级大于{2}时提升为+{3}
    2098: after((c, a) => {
      h.turnAura(c, 2098, a[0], {op: 'priorityConditional', bonus: a[1], gt: a[2], boosted: a[3]});
      return true;
    }),

    // 2263: 消耗自身的护盾值，每消耗{0}点附加给对手1回合的冻伤与1滴蚀砚之泪
    2263: after((c, a) => {
      const shield = c.self.shield ?? 0;
      if (shield <= 0 || a[0] <= 0) return false;
      c.self.shieldLostThisRound = (c.self.shieldLostThisRound ?? 0) + shield;
      c.self.shield = 0;
      c.log(`${c.self.name} 消耗全部 ${shield} 点护盾`);
      const count = Math.floor(shield / a[0]);
      if (count > 0 && c.target.hp > 0) {
        const freezeId = eng(5);
        for (let k = 0; k < count; k++) {
          putStatus(c, 'foe', freezeId, 1);
          const fts = ensureTs(c.target);
          const rec = fts['canglan:shiyanTear'] ?? {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0};
          if (rec.n < 4) rec.n += 1;
          fts['canglan:shiyanTear'] = rec;
        }
        c.log(`${c.target.name} 被附加 ${count} 滴蚀砚之泪（当前 ${c.target.traitState?.['canglan:shiyanTear']?.n ?? 0}/4）`);
      }
      return true;
    }),

    // 1399: 消除对手回合类效果，消除成功则对手{0}，未触发则自身免疫下{1}次受到的异常状态
    1399: skillFx((c, a) => {
      const {cleared} = c.clearRound(c.target);
      if (!cleared) return false;
      c.log(`${c.target.name} 回合类效果被消除`);
      const sid = eng(a[0]);
      if (sid && putStatus(c, 'foe', sid, null)) return true;
      h.grantTurn(c.self, 1399, null, {hits: a[1], kind: 'round', spec: {op: 'blockStatusHits'}});
      c.log(`${c.self.name} 追加异常未触发，免疫下 ${a[1]} 次受到的异常状态`);
      return true;
    }),

    // 2264: 附加自身最大体力{0}%百分比伤害，每有1道永恒之水改1/8为真伤，对手每有1滴蚀砚之泪改1/4为吸取
    2264: after((c, a) => {
      if (c.target.hp <= 0) return false;
      const base = Math.floor((c.self.maxHp * a[0]) / 100);
      if (base <= 0) return false;
      const waters = Math.max(0, Math.min(8, c.self.traitState?.['canglan:eternalWater']?.n ?? 0));
      const tears = Math.max(0, Math.min(4, c.target.traitState?.['canglan:shiyanTear']?.n ?? 0));
      const truePart = Math.floor((base * waters) / 8);
      const pctPart = base - truePart;
      let totalDealt = 0;
      if (pctPart > 0) totalDealt += h.hurt(c, c.target, {fixed: pctPart}, 'percent');
      if (truePart > 0 && c.target.hp > 0) totalDealt += h.hurt(c, c.target, {fixed: truePart}, 'trueDamage');
      if (totalDealt > 0) {
        c.log(`${c.target.name} 受到 ${totalDealt} 点王·浩露倾天伤害（真伤占比 ${waters}/8）`);
      }
      if (tears > 0 && totalDealt > 0 && c.self.hp > 0) {
        const drainAmt = Math.floor((totalDealt * tears) / 4);
        if (drainAmt > 0) {
          const gained = h.skillHeal(c, c.self, drainAmt);
          c.log(`${c.self.name} 蚀砚之泪（${tears}/4）吸取恢复 ${gained} 点体力`);
        }
      }
      return totalDealt > 0;
    }),

    // 834: {0}回合内自身能力提升状态被消除或吸取时，{1}回合内对手属性技能无效
    834: after((c, a) => {
      h.grantTurn(c.self, 834, a[0], {spec: {op: 'onStatUpClearedBlockStatusSkill', blockTurns: a[1]}});
      c.log(`${c.self.name} ${a[0]} 回合内能力提升被消除/吸取时，对手 ${a[1]} 回合属性技能无效`);
      return true;
    }),

    // 67: 当次攻击击败对方时减少对方下次出战精灵的最大体力1/{0}
    67: after((c, a) => {
      if (!(c.targetHpBefore > 0 && c.target.hp <= 0) || !c.state?.sideState) return false;
      const oppSs = c.state.sideState[1 - c.side];
      if (oppSs) oppSs.nextEntryMaxHpCutFrac = Math.max(oppSs.nextEntryMaxHpCutFrac ?? 0, a[0]);
      c.log(`击败 ${c.target.name}，对手下次出战精灵最大体力减少 1/${a[0]}`);
      return true;
    }),

    // 869: 附加自身速度{0}%的百分比伤害，每次触发增加{1}%，最高{2}%
    869: after((c, a) => {
      const ts = ensureTs(c.self);
      const key = `skill:869:${c.move?.ID ?? 0}`;
      const rec = ts[key] ?? {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0};
      const pct = Math.min(a[2], a[0] + rec.n * a[1]);
      rec.n += 1;
      ts[key] = rec;
      const raw = Math.floor((c.self.stats.spd * pct) / 100);
      const n = h.hurt(c, c.target, {fixed: raw}, 'percent');
      c.log(`${c.target.name} 受到速度 ${pct}% 的 ${n} 点百分比伤害`);
      return n > 0;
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
      hooks: ['voided'],
      apply(c, a) {
        const gained = h.skillHeal(c, c.self, Math.floor(c.self.maxHp / a[0]));
        h.grantTurn(c.self, 1794, null, {hits: a[1], spec: {op: 'incoming', kind: 'attack', pct: a[2], extra: true}});
        c.log(`${c.self.name} 技能无效，恢复 ${gained} 点体力且下 ${a[1]} 次受攻减伤 ${a[2]}%`);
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

    // 1762: 出手时若自身体力低于对手则{0}%令对手{1}，未触发则令自身下回合所有技能先制+{2}
    1762: after((c, a) => {
      if (c.self.hp < c.target.hp && rollStatusChance(c, a[0])) {
        const sid = eng(a[1]);
        if (sid && putStatus(c, 'foe', sid, null)) return true;
      }
      c.self.nextPriority = (c.self.nextPriority ?? 0) + a[2];
      c.log(`${c.self.name} 下回合所有技能先制 +${a[2]}`);
      return true;
    }),

    // 1348: {0}回合内若对手使用属性技能则随机附加{1}种异常状态，未触发则消除对手回合类效果
    1348: after((c, a) => {
      h.grantTurn(c.self, 1348, a[0], {spec: {op: 'onFoeStatusRandomStatusOrClear', count: a[1]}});
      c.log(`${c.self.name} ${a[0]} 回合内对手使用属性技能时随机附加 ${a[1]} 种异常，未触发则消回合`);
      return true;
    }),

    // 2255: 将对手的系别变为{0}系，若对手的系别中带有{0}系则对手下次使用的技能无效
    2255: after((c, a) => {
      if (c.target.hp <= 0) return false;
      const hadType = sharesTypeComponent(c.target.type, a[0], c.state?.data);
      c.target.baseType ??= c.target.type;
      c.target.type = a[0];
      c.target._tempDragonType = true;
      c.log(`${c.target.name} 的属性变为系别 ${a[0]}`);
      if (hadType) {
        c.target._nextSkillNegated = true;
        c.log(`${c.target.name} 原带该系别，下次使用的技能无效`);
      }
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

    // 1212: 消耗自身全部体力，使己方下只出战精灵令对手下{0}次使用的攻击技能无效且{1}回合内造成的攻击伤害额外提升{2}%
    1212: after((c, a) => {
      c.self.hp = 0;
      if (c.state?.sideState?.[c.side]) {
        const ss = c.state.sideState[c.side];
        ss.nextAllyNegateFoeAtkHits = Math.max(ss.nextAllyNegateFoeAtkHits ?? 0, a[0]);
        ss.nextAllyExtraAmp = {turns: a[1], pct: a[2]};
      }
      c.log(`${c.self.name} 消耗全部体力退场，己方下只出战精灵获攻击无效护持与 ${a[1]} 回合 +${a[2]}% 伤害`);
      return true;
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

    // 2395: 携带此技能时，每次登场时移除自身专属特性中的“回合开始时”，之后自身的符文锁链效果改为符文咒印
    2395: after(() => true),

    // 1978: 消除对手能力提升状态，消除成功则{0}%令对手{1}，未触发则附加自身最大体力1/{2}的百分比伤害
    1978: skillFx((c, a) => {
      if (!clearStageSign(c.target, 'up')) return false;
      c.log(`${c.target.name} 的能力提升被消除`);
      const sid = eng(a[1]);
      if (sid && rollStatusChance(c, a[0]) && putStatus(c, 'foe', sid, null)) return true;
      const n = h.hurt(c, c.target, {fixed: Math.floor(c.self.maxHp / a[2])}, 'percent');
      c.log(`${c.self.name} 追加异常未触发，附加 ${n} 点百分比伤害`);
      return n > 0;
    }),

    // 2393: {0}回合内，双方每处于1种属性技能无效状态，自身造成的技能伤害额外提升{1}%
    2393: {
      hooks: ['afterAttack', 'outgoing'],
      apply(c, a) {
        if (c.hook === 'afterAttack') {
          h.grantTurn(c.self, 2393, a[0], {spec: {op: 'statusBlockCountAmp', pct: a[1]}});
          return true;
        }
        return false;
      },
    },

    // 2388: 解除自身所处的异常状态并消耗自身当前体力的{0}%，本次技能附加自身最大体力值{1}%的{2}系属性伤害
    2388: after((c, a) => {
      if (c.self.statuses?.length) {
        c.self.statuses = [];
        c.log(`${c.self.name} 解除自身异常状态`);
      }
      const spend = Math.floor((c.self.hp * a[0]) / 100);
      c.self.hp = Math.max(1, c.self.hp - spend);
      const raw = Math.floor((c.self.maxHp * a[1]) / 100);
      const mult = c.effectiveness ? c.effectiveness(a[2], c.target.type) : 1;
      const amt = Math.floor(raw * mult);
      const n = h.hurt(c, c.target, {fixed: amt}, 'attribute');
      c.log(`${c.target.name} 受到 ${n} 点系别属性伤害（×${mult}）`);
      return n > 0;
    }),

    // 2394: 技能无效时，触发1次符文锁链
    2394: {
      hooks: ['voided'],
      apply(c) {
        return installRuneChainOrCurse({
          self: c.self,
          grantTurn: (f, id, turns, opts) => h.grantTurn(f, id, turns, opts),
          log: c.log,
        }, 2);
      },
    },

    // 1393: {0}回合内每回合使用技能则令对手防御-{1}、速度-{2}，未触发则附加对手最大体力1/{3}的百分比伤害
    1393: after((c, a) => {
      h.skillGate(c, 1393, a[0], {op: 'roundStatDownOrPercent', def: a[1], spd: a[2], frac: a[3]});
      return true;
    }),
  };
}
