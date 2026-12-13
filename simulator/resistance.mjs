/**
 * Seer Peak PvP Resistance System (抗性系统).
 *
 * - Damage resistances (Peak default enabled): 35% fixed damage, 35% percent damage, 35% crit damage.
 * - Status immunity resistances:
 *     - 1 primary status at 55% immunity
 *     - 1 secondary status at 18% immunity
 *     - all other negative statuses at 5% base immunity
 * - When `config.resistance` is omitted/null, returns null so legacy unit tests remain bit-identical.
 */
import {STATUS_DEFS} from './statuses.mjs';

/** 6 mainstream high-frequency Peak control statuses (used for RL/co-evolution build search). */
export const RESISTANCE_CORE_NAMES = ['睡眠', '害怕', '疲惫', '麻痹', '冰封', '焚烬'];

/** All 10 control statuses commonly encountered in Peak (core 6 + 4 niche: 石化/瘫痪/诅咒/感染). */
export const RESISTANCE_ALL_NAMES = [
  '睡眠', '害怕', '疲惫', '麻痹', '冰封', '焚烬',
  '石化', '瘫痪', '诅咒', '感染',
];

const NAME_TO_STATUS_ID = new Map(
  Object.entries(STATUS_DEFS).map(([id, def]) => [def.name, Number(id)]),
);

export function resolveStatusId(spec) {
  if (spec == null || spec === '') return null;
  if (typeof spec === 'number') {
    if (!STATUS_DEFS[spec]) throw Error(`未知抗性异常编号 ${spec}`);
    return spec;
  }
  const id = NAME_TO_STATUS_ID.get(String(spec).trim());
  if (!id) throw Error(`未知抗性异常名称 ${spec}`);
  return id;
}

function clampPct(val, fallback) {
  const n = val == null ? fallback : Number(val);
  if (!Number.isFinite(n) || n < 0 || n > 100) throw Error(`抗性百分比需在 0–100 之间: ${val}`);
  return Math.round(n);
}

/**
 * Build a standard Peak PvP resistance profile:
 * 35% fixed/percent/crit reduction + 55% primary + 18% secondary + 5% other negative statuses.
 */
export function peakResistance({
  primary = '睡眠',
  secondary = '疲惫',
  tertiary = null,
  fixedPct = 35,
  percentPct = 35,
  critPct = 35,
  primaryPct = 55,
  secondaryPct = 18,
  tertiaryPct = null,
  otherPct = 5,
} = {}) {
  return normalizeResistance({
    fixedPct,
    percentPct,
    critPct,
    primary,
    primaryPct,
    secondary,
    secondaryPct,
    ...(tertiary != null ? {tertiary} : {}),
    ...(tertiaryPct != null ? {tertiaryPct} : {}),
    otherPct,
  });
}

/**
 * Normalize a fighter's resistance config. Returns null when omitted/disabled.
 */
export function normalizeResistance(raw) {
  if (raw == null || raw === false) return null;
  if (raw === true || raw === 'peak') return peakResistance();
  if (typeof raw !== 'object' || Array.isArray(raw)) throw Error('抗性配置无效');
  const primary = resolveStatusId(raw.primary);
  let secondary = resolveStatusId(raw.secondary);
  if (primary != null && secondary === primary) secondary = null;
  let tertiary = resolveStatusId(raw.tertiary);
  if (tertiary != null && (tertiary === primary || tertiary === secondary)) tertiary = null;
  const otherPct = clampPct(raw.otherPct, 5);
  const out = {
    fixedPct: clampPct(raw.fixedPct, 35),
    percentPct: clampPct(raw.percentPct, 35),
    critPct: clampPct(raw.critPct, 35),
    primary,
    primaryPct: clampPct(raw.primaryPct, 55),
    secondary,
    secondaryPct: clampPct(raw.secondaryPct, 18),
    otherPct,
  };
  if (raw.tertiary != null || raw.tertiaryPct != null) {
    out.tertiary = tertiary ?? null;
    out.tertiaryPct = raw.tertiaryPct != null ? clampPct(raw.tertiaryPct, otherPct) : null;
  }
  return out;
}

/**
 * Effective status immunity probability (0–100) for a given incoming statusId.
 * Positive buffs (tab === 3, e.g. 星赐/砥砺/雷解) are never resisted.
 */
export function statusResistancePct(fighter, statusId, ignorePct = 0) {
  const res = fighter?.resistance;
  if (!res) return 0;
  const def = STATUS_DEFS[statusId];
  if (!def || def.tab === 3) return 0;
  const heroPrecept = fighter?.traitState?.['wuji:heroPrecept']?.a === 1;
  const destinyShelter = fighter?.traitState?.['xituo:destinyShelter']?.a === 1 || fighter?.traitState?.xituoDestinyShelter === true;
  let base = (heroPrecept || destinyShelter) ? 0 : (res.otherPct ?? 0);
  if (res.byStatusId && res.byStatusId[statusId] != null) {
    base = Number(res.byStatusId[statusId]);
    if (destinyShelter && base > 0) {
      base = 100;
    } else if (heroPrecept) {
      const vals = Object.values(res.byStatusId).map(Number);
      if (vals.length && base >= Math.max(...vals) && base > 0) base = 100;
    }
    if (fighter?.traitState?.['mhwt:bao']?.a === 1 && base <= 50) base = Math.max(0, base - 20);
  return Math.max(0, Math.min(100, base - (ignorePct || 0)));
  }
  const priPct = res.primary != null ? (res.primaryPct ?? 55) : -1;
  const secPct = res.secondary != null ? (res.secondaryPct ?? 18) : -1;
  const terPct = (res.tertiary != null && res.tertiaryPct != null) ? res.tertiaryPct : -1;
  if (res.primary != null && statusId === res.primary) {
    base = (destinyShelter && priPct > 0) || (heroPrecept && priPct >= secPct && priPct >= terPct) ? 100 : priPct;
  } else if (res.secondary != null && statusId === res.secondary) {
    base = (destinyShelter && secPct > 0) || (heroPrecept && secPct > priPct && secPct >= terPct) ? 100 : secPct;
  } else if (res.tertiary != null && statusId === res.tertiary && res.tertiaryPct != null) {
    base = (destinyShelter && terPct > 0) || (heroPrecept && terPct > priPct && terPct > secPct) ? 100 : terPct;
  }
  if (fighter?.traitState?.['mhwt:bao']?.a === 1 && base <= 50) base = Math.max(0, base - 20);
  return Math.max(0, Math.min(100, base - (ignorePct || 0)));
}

/**
 * Reduce fixed or percent damage by the defender's resistance (trueDamage is never reduced).
 */
export function applyDamageResistance(target, amount, channel) {
  if (!(amount > 0)) return amount;
  const extra = extraDamageResistPct(target);
  if (!target?.resistance && !extra) return amount;
  if (channel !== 'fixed' && channel !== 'percent') return amount;
  const base = channel === 'fixed' ? (target.resistance?.fixedPct ?? 0) : (target.resistance?.percentPct ?? 0);
  const pct = Math.min(100, base + extra);
  if (pct <= 0) return amount;
  return Math.floor((amount * (100 - pct)) / 100);
}

/**
 * Soul-granted bonus to every damage resistance (fixed / percent / crit), e.g. 战之狂热·英卡洛斯 (879)
 * 「伤害抗性减免额外提高15%」. Stored as traitState['resist:extraPct'].n by the soul's entry primitive.
 */
export function extraDamageResistPct(target) {
  const n = target?.traitState?.['resist:extraPct']?.n ?? 0;
  return n > 0 ? n : 0;
}

/** Defender's crit-damage resistance (0–100) including soul-granted extra resistance. */
export function effectiveCritResist(target) {
  return Math.min(100, (target?.critResist ?? 0) + (target?.monsterId === 3586 ? 0 : extraDamageResistPct(target)));
}
