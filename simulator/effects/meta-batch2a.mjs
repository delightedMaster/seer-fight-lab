// Meta Top 20 Batch 2A skill SideEffects: 灭战神决·盖亚 (4766), 混元天尊 (3788), 武心婵 (4500).
import {STAT_KEYS, applyOutgoingAmp, clearMoveSlotsPp, hasStatUp} from './ops.mjs';
import {STATUS_DEFS, CLIENT_STATUS_NAMES, engineStatusFromClient} from '../statuses.mjs';
import {putStatus, rollStatusChance, STATUS_LISTS} from './conditional-status.mjs';

export const META_BATCH2A_SHAPES = {
  // 共享 SE (733)
  733: 'D',
  // 武心婵 (4500)
  1984: 'tp',
  1985: 'p',
  1986: 'n',
  1987: 'p',
  1988: 'n',
  1990: 'd',
  1991: 'd',
  1992: '',
  1993: 'tn',
  1994: 'tnt',
  1995: '',
};

const roll = (c, p) => c.random() * 100 < p;
const eng = idx => engineStatusFromClient(idx);
const ALL_RANDOM_IDS = STATUS_LISTS[176].names.map(name => eng(CLIENT_STATUS_NAMES.indexOf(name))).filter(Boolean);
const CTRL_RANDOM_IDS = ALL_RANDOM_IDS.filter(id => STATUS_DEFS[id]?.control);

function ensureTs(f) {
  if (!f.traitState) f.traitState = {};
  return f.traitState;
}

// --- 武心婵 龙鳞 helpers ---
export function getScales(f) {
  const st = f?.traitState?.['wuxin:scales'];
  const bits = st?.n ?? 0;
  return {
    red: Boolean(bits & 1),
    yellow: Boolean(bits & 2),
    blue: Boolean(bits & 4),
    white: Boolean(bits & 8) && (st?.l ?? 0) > 0,
    countTri: ((bits & 1) ? 1 : 0) + ((bits & 2) ? 1 : 0) + ((bits & 4) ? 1 : 0),
    any: Boolean(bits & 7) || (Boolean(bits & 8) && (st?.l ?? 0) > 0),
  };
}

export function grantTriScales(f, log) {
  const st = ensureTs(f);
  const rec = st['wuxin:scales'] ?? {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0};
  rec.n = (rec.n ?? 0) | 7;
  st['wuxin:scales'] = rec;
  log?.(`${f.name} 获得红色、黄色、蓝色龙鳞`);
}

function reverseSelfStatDown(c) {
  let flipped = false;
  for (const k of STAT_KEYS) {
    if ((c.self.stages[k] ?? 0) < 0) {
      c.self.stages[k] = -c.self.stages[k];
      flipped = true;
    }
  }
  if (flipped) c.log(`${c.self.name} 反转了自身能力下降状态`);
  return flipped;
}

export function buildMetaBatch2A(h) {
  const after = apply => ({hooks: ['afterAttack'], apply});
  const out = apply => ({hooks: ['outgoing'], apply});
  const prio = apply => ({hooks: ['priority'], apply});

  return {
    // --- 灭战神决·盖亚 (4766) ---
    733: after((c, a) => {
      if (!reverseSelfStatDown(c)) return;
      const sid = eng(a[0]);
      if (sid) putStatus(c, 'foe', sid, null);
    }),
    // --- 武心婵 (4500) ---
    1984: after((c, a) => {
      h.grantTurn(c.self, 1984, a[0], {spec: {op: 'incoming', kind: 'attack', pct: a[1]}});
      c.log(`${c.self.name} ${a[0]} 回合内受到的攻击伤害额外减少 ${a[1]}%`);
    }),
    1985: out((c, a) => {
      const sc = getScales(c.self);
      const pct = (sc.red || sc.white) ? a[0] * 2 : a[0];
      applyOutgoingAmp(c, pct, false);
    }),
    1986: after((c, a) => {
      const sc = getScales(c.self);
      const dmg = (sc.red || sc.white) ? a[0] * 2 : a[0];
      const dealt = h.hurt(c, c.target, {fixed: dmg}, 'fixed');
      c.log(`${c.target.name} 受到 ${dealt} 点固定伤害`);
    }),
    1987: after((c, a) => {
      const sc = getScales(c.self);
      const pct = (sc.red || sc.white) ? a[0] * 2 : a[0];
      const dealt = h.applyPink(c, c.target, Math.floor((c.self.maxHp * pct) / 100));
      c.log(`${c.target.name} 受到 ${dealt} 点百分比伤害`);
    }),
    1988: after((c, a) => {
      const sc = getScales(c.self);
      const pool = (sc.yellow || sc.white) ? [...CTRL_RANDOM_IDS] : [...ALL_RANDOM_IDS];
      for (let i = 0; i < a[0] && pool.length; i++) {
        const j = Math.floor(c.random() * pool.length);
        const sid = pool.splice(j, 1)[0];
        putStatus(c, 'foe', sid, null);
      }
    }),
    1990: after((c, a) => {
      const sc = getScales(c.self);
      const delta = (sc.blue || sc.white) ? -a[0] * 2 : -a[0];
      h.buffAll(c, delta, c.target);
    }),
    1991: after((c, a) => {
      const sc = getScales(c.self);
      const delta = sc.any ? a[0] * 2 : a[0];
      h.buffAll(c, delta, c.self);
    }),
    1992: after((c) => {
      const sc = getScales(c.self);
      if (!sc.any) grantTriScales(c.self, c.log);
    }),
    1993: after((c, a) => {
      h.grantTurn(c.self, 1993, a[0], {spec: {op: 'customSkillAura', kind: 'trueDmg', amount: a[1]}});
      c.log(`${c.self.name} ${a[0]} 回合内使用技能附加 ${a[1]} 点真实伤害`);
    }),
    1994: after((c, a) => {
      const sc = getScales(c.self);
      if (sc.countTri > 0) {
        h.delayedAura(c, 1994, a[0], {op: 'priority', a: sc.countTri * a[1]}, c.self);
      }
      if (sc.white) {
        h.delayedAura(c, 1994, a[2], {op: 'switchBlock', actsOn: 'foe'}, c.self);
        h.delayedAura(c, 1994, a[2], {op: 'priorityBlock', actsOn: 'foe'}, c.self);
        c.log(`${c.self.name} 持有白色龙鳞，${c.target.name} 下 ${a[2]} 回合无法主动切换且先制失效`);
      }
    }),
    1995: after((c) => {
      const sc = getScales(c.self);
      const st = ensureTs(c.self);
      const triCount = sc.countTri;
      const hadWhite = sc.white;
      if (st['wuxin:scales']) { st['wuxin:scales'].n = 0; st['wuxin:scales'].l = 0; }
      if (triCount > 0) {
        c.self.effects.push({id: 821, kind: 'round', turns: triCount, hits: null, shield: null, bind: 'self'});
        h.grantTurn(c.self, 1995, triCount, {spec: {op: 'lockStatUp'}});
        if (c.target?.hp > 0) {
          h.grantTurn(c.target, 1995, triCount, {spec: {op: 'lockStatDown'}});
        }
        c.log(`${c.self.name} 解放 ${triCount} 种三色龙鳞，获得 ${triCount} 回合回合类与能力提升保护并锁定对手能力下降`);
      }
      if (hadWhite) {
        h.grantTurn(c.self, 1995, null, {hits: 1, spec: {op: 'outgoingMul', a: 2, attacksOnly: true}});
        if (c.target.hp > 0) {
          h.hurt(c, c.target, {fixed: 300}, 'fixed');
          h.applyPink(c, c.target, Math.floor(c.self.maxHp * 0.3));
          const pool = [...CTRL_RANDOM_IDS];
          for (let i = 0; i < 2 && pool.length; i++) {
            const j = Math.floor(c.random() * pool.length);
            putStatus(c, 'foe', pool.splice(j, 1)[0], null);
          }
          h.buffAll(c, -2, c.target);
        }
        c.log(`${c.self.name} 解放白色龙鳞，爆发 300 固伤 + 30% 粉伤 + 双控 + 全属性-2 + 下次攻击伤害翻倍`);
      }
    }),
  };
}
