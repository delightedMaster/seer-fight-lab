// Issue #27: souls whose text depends on the bag or on teammates. The single-battle simulator has
// no bag, so each dependency is resolved to a fixed default here, before the closed grammar runs.
//
// - 奥托 "背包内每存在一种三兄弟精灵…（最多…）": all three brothers are assumed present → the cap.
// - 卧龙诸葛 "自身位于背包中时…": only acts while benched; in a single battle it never fires → dropped.
// - "组合加成已激活/未激活" (+ a "PS：激活时…" note): a version label; each version states its own
//   numbers, so the label and the note about the other version are removed.
// - "伙伴效果/伙伴特性" (X 战队、五虎将、战神兄弟、米瑞斯): treated as permanent once unlocked.

export const BAG_ALLIES_ASSUMPTION = '单挑没有背包，按背包内三兄弟精灵齐全（3 种）结算，取每回合恢复的上限值（见 #27）。';
export const MULTI_BATTLE_ASSUMPTION = '原文限定“在多精灵对战中、指定队友同时存活于出战背包时”；单挑按条件已满足处理（见 #27 的默认值约定）。';
export const PARTNER_ASSUMPTION = '“伙伴效果/伙伴特性”按开启后常驻处理，不检查背包或队友是否在场（依据社区资料，见 #27）。';

// Whole-text rewrite: strip version labels that are not battle conditions.
export function stripVersionLabels(text) {
  return text.replace(/(?:PS：[^|;；。]*?)?组合加成(?:已|未)激活$/, '');
}

// Per-clause rewrite. Returns {text, assumptions} or {skip: true} for a clause that has no
// effect in a single battle. Returns null when the clause is unrelated to the bag or teammates.
export function teamClause(part) {
  if (/^自身位于背包中时/.test(part)) return {skip: true};
  let m;
  // 金角/银角 先手攻击 (BWIKI text via text-overrides.mjs): the multi-battle + bag-teammate gate defaults to satisfied.
  if ((m = part.match(/^在多精灵对战中，[^，]+同时存活于出战背包时，(.+)$/)))
    return {text: m[1], assumptions: [MULTI_BATTLE_ASSUMPTION]};
  if ((m = part.match(/^背包内每存在一种三兄弟精灵时自身每回合恢复(\d+)点体力（最多每回合恢复(\d+)点）$/)))
    return {text: `每回合恢复${m[2]}点体力`, assumptions: [BAG_ALLIES_ASSUMPTION]};
  if ((m = part.match(/^（[^（）]*伙伴效果[:：](.+)）$/)))
    return {text: m[1], assumptions: [PARTNER_ASSUMPTION]};
  if ((m = part.match(/^伙伴(?:效果|特性)[:：]?(.+)$/)))
    return {text: m[1], assumptions: [PARTNER_ASSUMPTION]};
  return null;
}
