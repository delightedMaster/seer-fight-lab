/**
 * Immutable read-only `DamageResult` value object aligned with Seer damage taxonomy
 * (`docs/mechanics-reference/glossary/07-伤害类型.md` & `timings/时点一览.md`).
 *
 * Explicitly separates:
 *   - `resisted` (100% resistance zeroing, e.g. 星皇/混元)
 *   - `prevented` (immunity / lion-shield / block / convertToHeal)
 *   - `shieldAbsorbed` (red-damage shield absorption)
 *   - `barrierAbsorbed` (pink-damage barrier absorption — NOT immunity!)
 *   - `hpLoss` (actual HP deducted) vs `dealtDamage` (post-mitigation/post-shield amount) vs `rawDamage` (pre-pipeline)
 *   - `isHpAdjustment` (false for damage; true for 改血/瞬杀/体力消耗 which do not trigger 受到致命伤害时)
 */

/**
 * @typedef {import('./types.mjs').DamageChannel} DamageChannel
 */

/**
 * Create a frozen, read-only `DamageResult` object.
 * @param {Partial<import('./types.mjs').DamageResult> & {
 *   channel: DamageChannel | 'attribute',
 *   resisted?: boolean,
 *   preShieldAmount?: number,
 *   blockedAmount?: number,
 *   convertedToHeal?: number,
 *   isHpAdjustment?: boolean,
 *   reason?: string,
 * }} fields
 */
export function createDamageResult(fields) {
  const rawDamage = Math.max(0, Math.floor(fields.rawDamage ?? 0));
  const preShieldAmount = Math.max(0, Math.floor(fields.preShieldAmount ?? rawDamage));
  const dealtDamage = Math.max(0, Math.floor(fields.dealtDamage ?? 0));
  const hpLoss = Math.max(0, Math.floor(fields.hpLoss ?? 0));
  const shieldAbsorbed = Math.max(0, Math.floor(fields.shieldAbsorbed ?? 0));
  const barrierAbsorbed = Math.max(0, Math.floor(fields.barrierAbsorbed ?? 0));
  const blockedAmount = Math.max(0, Math.floor(fields.blockedAmount ?? 0));
  const convertedToHeal = Math.max(0, Math.floor(fields.convertedToHeal ?? 0));

  return Object.freeze({
    channel: fields.channel ?? 'fixed',
    rawDamage,
    preShieldAmount,
    dealtDamage,
    hpLoss,
    shieldAbsorbed,
    barrierAbsorbed,
    resisted: Boolean(fields.resisted),
    prevented: Boolean(fields.prevented),
    blockedAmount,
    convertedToHeal,
    survivedLethal: Boolean(fields.survivedLethal),
    crit: Boolean(fields.crit),
    isHpAdjustment: Boolean(fields.isHpAdjustment),
    reason: fields.reason ?? (hpLoss > 0 ? 'ok' : 'zero'),
  });
}

/**
 * True when damage was negated by immunity, block, or 100% resistance (NOT merely absorbed by shield/barrier).
 * @param {ReturnType<typeof createDamageResult> | null | undefined} res
 * @returns {boolean}
 */
export function wasDamagePreventedOrResisted(res) {
  return Boolean(res && (res.prevented || res.resisted));
}

/**
 * True when non-zero post-mitigation damage was fully absorbed by shield or barrier (hpLoss === 0).
 * @param {ReturnType<typeof createDamageResult> | null | undefined} res
 * @returns {boolean}
 */
export function wasDamageFullyAbsorbed(res) {
  return Boolean(
    res
    && res.hpLoss === 0
    && !res.prevented
    && !res.resisted
    && (res.shieldAbsorbed > 0 || res.barrierAbsorbed > 0),
  );
}
