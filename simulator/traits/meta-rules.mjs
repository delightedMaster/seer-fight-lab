/**
 * Built-in Batch 1–14 cross-spirit rule registrations on `RuleCenter`.
 *
 * Loaded once by `simulator/traits/index.mjs` so `traits/index.mjs` and `engine.mjs`
 * stay decoupled from per-batch spirit modules.
 *
 * Future spirit batches (Batch 15+) do NOT need to edit this file:
 * they can call `registerRule(RULE_CHANNELS.*, ...)` directly inside their own module.
 */
import { RULE_CHANNELS, registerRule } from '../kernel/rule-center.mjs';
import { hasGammaCritGuard, shentuSwitchLock } from './meta-ops.mjs';
import { metaBatch2ABlocks } from './meta-ops-b2a.mjs';
import { metaBatch2BBlocks } from './meta-ops-b2b.mjs';
import { metaBatch3BBlocks, lianzhuBlocksHeal } from './meta-ops-b3b.mjs';
import { metaBatch4BBlocks } from './meta-ops-b4b.mjs';
import { metaBatch5Blocks } from './meta-ops-b5.mjs';
import { metaBatch7BBlocksStatus } from './meta-ops-b7b.mjs';
import { suojieBlocksStatus, moruierBlocksStatus, moruierBlocksStatDown } from './meta-ops-b9a.mjs';
import { zhaoyunBlocksStatus, xieyanBlocksStatus, xieyanBlocksStatDown } from './meta-ops-b9b.mjs';
import {
  puniBlocksStatus, puniBlocksStatDown, guangtangBlocksStatDown,
  qilingBlocksStatus, qilingBlocksStatDown,
} from './meta-ops-b10a.mjs';
import { gelaoruiFoeAtkPriCappedZero } from './meta-ops-b10b.mjs';
import { isSishaGuilingActive, bailuoPercentDamageScale } from './meta-ops-b11a.mjs';
import { yingzhengBlocksStatus, yingzhengIsSelfSwitchBlocked, yingzhengCapsFoePriority } from './meta-ops-b11b.mjs';
import {
  kenzhateBlocksStatus, kenzhateBlocksStatDown,
  xinghuangBlocksStatus, xinghuangBlocksStatDown,
  akeFixedDamageScale,
} from './meta-ops-b12a.mjs';
import {
  kongyuanBlocksStatus, gelaonsiImmuneStatus,
  xituoBlocksFoeHeal, xituoPinkDamageScale, liumengHasHope,
} from './meta-ops-b12b.mjs';
import { metaBatch14Blocks, weiyueHealFactor, weiyuePinkDamageMul } from './meta-ops-b14.mjs';

const isPvp = (battle) => (battle?.boss ?? 0) === 0;

// ---------------------------------------------------------------------------
// 1. Global / inherited status & statDown immunity (run BEFORE fighter.traits empty check)
// ---------------------------------------------------------------------------
registerRule(RULE_CHANNELS.BLOCKS_STATUS_GLOBAL, 'b9a:moruierBlessing',
  ({ fighter, battle }) => moruierBlocksStatus(fighter, battle), { priority: 10 });
registerRule(RULE_CHANNELS.BLOCKS_STATUS_GLOBAL, 'b11a:sishaGuiling',
  ({ battle }) => isPvp(battle) && isSishaGuilingActive(battle), { priority: 20 });
registerRule(RULE_CHANNELS.BLOCKS_STATUS_GLOBAL, 'b12a:xinghuangBlessing',
  ({ fighter, battle }) => xinghuangBlocksStatus(fighter, battle), { priority: 30 });
registerRule(RULE_CHANNELS.BLOCKS_STATUS_GLOBAL, 'b12b:gelaonsiInherited',
  ({ fighter, id, battle }) => isPvp(battle) && gelaonsiImmuneStatus(fighter, id, battle), { priority: 40 });

registerRule(RULE_CHANNELS.BLOCKS_STAT_DOWN_GLOBAL, 'b12a:xinghuangBlessing',
  ({ fighter, battle }) => xinghuangBlocksStatDown(fighter, battle), { priority: 10 });

// ---------------------------------------------------------------------------
// 2. Trait-holder status immunity (exact original order preserved)
// ---------------------------------------------------------------------------
registerRule(RULE_CHANNELS.BLOCKS_STATUS, 'b2a:blocks',
  ({ fighter, battle }) => isPvp(battle) && metaBatch2ABlocks(fighter, 'status'), { priority: 10 });
registerRule(RULE_CHANNELS.BLOCKS_STATUS, 'b2b:blocks',
  ({ fighter, random }) => metaBatch2BBlocks(fighter, 'status', random), { priority: 20 });
registerRule(RULE_CHANNELS.BLOCKS_STATUS, 'b3b:blocks',
  ({ fighter, battle }) => isPvp(battle) && metaBatch3BBlocks(fighter, 'status', battle), { priority: 30 });
registerRule(RULE_CHANNELS.BLOCKS_STATUS, 'b4b:blocks',
  ({ fighter, id, battle }) => isPvp(battle) && metaBatch4BBlocks(fighter, 'status', id), { priority: 40 });
registerRule(RULE_CHANNELS.BLOCKS_STATUS, 'b5:blocks',
  ({ fighter, battle }) => isPvp(battle) && metaBatch5Blocks(fighter, 'status', battle), { priority: 50 });
registerRule(RULE_CHANNELS.BLOCKS_STATUS, 'b7b:yueying',
  ({ fighter, id, battle }) => isPvp(battle) && metaBatch7BBlocksStatus(fighter, id, battle), { priority: 60 });
registerRule(RULE_CHANNELS.BLOCKS_STATUS, 'b9a:suojie',
  ({ fighter, id, battle }) => isPvp(battle) && suojieBlocksStatus(fighter, id), { priority: 70 });
registerRule(RULE_CHANNELS.BLOCKS_STATUS, 'b9b:zhaoyun',
  ({ fighter, battle }) => isPvp(battle) && zhaoyunBlocksStatus(fighter, battle), { priority: 80 });
registerRule(RULE_CHANNELS.BLOCKS_STATUS, 'b9b:xieyan',
  ({ fighter, battle, activeToxic }) => isPvp(battle) && xieyanBlocksStatus(fighter, battle, { isActiveToxic: activeToxic }), { priority: 90 });
registerRule(RULE_CHANNELS.BLOCKS_STATUS, 'b11b:yingzheng',
  ({ fighter, id, battle }) => isPvp(battle) && yingzhengBlocksStatus(fighter, id, battle), { priority: 100 });
registerRule(RULE_CHANNELS.BLOCKS_STATUS, 'b12a:kenzhate',
  ({ fighter, battle }) => isPvp(battle) && kenzhateBlocksStatus(fighter, battle), { priority: 110 });
registerRule(RULE_CHANNELS.BLOCKS_STATUS, 'b12b:kongyuan',
  ({ fighter, battle }) => isPvp(battle) && kongyuanBlocksStatus(fighter, battle), { priority: 120 });
registerRule(RULE_CHANNELS.BLOCKS_STATUS, 'b14:blocks',
  ({ fighter, foe, id, battle }) => isPvp(battle) && metaBatch14Blocks(fighter, foe, battle, 'status', id), { priority: 130 });
// Boss-valid status immunities (圣灵谱尼 圣洁 & 启灵元神 神启)
registerRule(RULE_CHANNELS.BLOCKS_STATUS, 'b10a:puni',
  ({ fighter }) => puniBlocksStatus(fighter), { priority: 140 });
registerRule(RULE_CHANNELS.BLOCKS_STATUS, 'b10a:qiling',
  ({ fighter, battle }) => qilingBlocksStatus(fighter, battle), { priority: 150 });

// ---------------------------------------------------------------------------
// 3. Trait-holder statDown immunity (exact original order preserved)
// ---------------------------------------------------------------------------
registerRule(RULE_CHANNELS.BLOCKS_STAT_DOWN, 'b1:gammaCritGuard',
  ({ fighter, battle }) => isPvp(battle) && hasGammaCritGuard(fighter), { priority: 10 });
registerRule(RULE_CHANNELS.BLOCKS_STAT_DOWN, 'b2a:blocks',
  ({ fighter, battle }) => isPvp(battle) && metaBatch2ABlocks(fighter, 'statDown'), { priority: 20 });
registerRule(RULE_CHANNELS.BLOCKS_STAT_DOWN, 'b2b:blocks',
  ({ fighter, random }) => metaBatch2BBlocks(fighter, 'statDown', random), { priority: 30 });
registerRule(RULE_CHANNELS.BLOCKS_STAT_DOWN, 'b3b:blocks',
  ({ fighter, battle }) => isPvp(battle) && metaBatch3BBlocks(fighter, 'statDown', battle), { priority: 40 });
registerRule(RULE_CHANNELS.BLOCKS_STAT_DOWN, 'b4b:blocks',
  ({ fighter, id, battle }) => isPvp(battle) && metaBatch4BBlocks(fighter, 'statDown', id), { priority: 50 });
registerRule(RULE_CHANNELS.BLOCKS_STAT_DOWN, 'b5:blocks',
  ({ fighter, battle }) => isPvp(battle) && metaBatch5Blocks(fighter, 'statDown', battle), { priority: 60 });
registerRule(RULE_CHANNELS.BLOCKS_STAT_DOWN, 'b9a:moruier',
  ({ fighter, battle }) => isPvp(battle) && moruierBlocksStatDown(fighter, battle), { priority: 70 });
registerRule(RULE_CHANNELS.BLOCKS_STAT_DOWN, 'b9b:xieyan',
  ({ fighter, battle }) => isPvp(battle) && xieyanBlocksStatDown(fighter, battle), { priority: 80 });
registerRule(RULE_CHANNELS.BLOCKS_STAT_DOWN, 'b10a:guangtang',
  ({ fighter, battle }) => isPvp(battle) && guangtangBlocksStatDown(fighter, battle), { priority: 90 });
registerRule(RULE_CHANNELS.BLOCKS_STAT_DOWN, 'b12a:kenzhate',
  ({ fighter, battle }) => isPvp(battle) && kenzhateBlocksStatDown(fighter, battle), { priority: 100 });
// Boss-valid statDown immunities
registerRule(RULE_CHANNELS.BLOCKS_STAT_DOWN, 'b10a:puni',
  ({ fighter }) => puniBlocksStatDown(fighter), { priority: 110 });
registerRule(RULE_CHANNELS.BLOCKS_STAT_DOWN, 'b10a:qiling',
  ({ fighter, battle }) => qilingBlocksStatDown(fighter, battle), { priority: 120 });

// ---------------------------------------------------------------------------
// 4. Voluntary switch lock rules (`isSwitchBlocked`)
// ---------------------------------------------------------------------------
registerRule(RULE_CHANNELS.BLOCKS_SWITCH, 'b1:shentuSwitchLock',
  ({ state }) => Boolean(state && shentuSwitchLock(state)), { priority: 10 });
registerRule(RULE_CHANNELS.BLOCKS_SWITCH, 'b11a:sishaGuiling',
  ({ state }) => Boolean(state && isSishaGuilingActive(state)), { priority: 20 });
registerRule(RULE_CHANNELS.BLOCKS_SWITCH, 'b11b:yingzhengLock',
  ({ fighter, state }) => Boolean(state && yingzhengIsSelfSwitchBlocked(fighter, state)), { priority: 30 });

// ---------------------------------------------------------------------------
// 5. Heal block & heal multiplier rules (`restoreWithTraits`)
// ---------------------------------------------------------------------------
registerRule(RULE_CHANNELS.BLOCKS_HEAL, 'b3b:lianzhu',
  ({ fighter, state }) => lianzhuBlocksHeal(state, fighter), { priority: 10 });
registerRule(RULE_CHANNELS.BLOCKS_HEAL, 'b11a:sishaGuiling',
  ({ state }) => isSishaGuilingActive(state), { priority: 20 });
registerRule(RULE_CHANNELS.BLOCKS_HEAL, 'b12b:xituoBurn',
  ({ fighter, state }) => xituoBlocksFoeHeal(fighter, state), { priority: 30 });

registerRule(RULE_CHANNELS.HEAL_MULTIPLIER, 'b14:weiyue',
  ({ fighter, state }) => weiyueHealFactor(fighter, state), { priority: 10 });

// ---------------------------------------------------------------------------
// 6. Pink damage incoming / outgoing scaling rules (`damageDetailed`)
// ---------------------------------------------------------------------------
registerRule(RULE_CHANNELS.PINK_INCOMING_SCALE, 'b12b:xituo',
  ({ fighter, channel, state, benchBypass }) => (benchBypass ? 1 : xituoPinkDamageScale(fighter, channel, state)), { priority: 10 });
registerRule(RULE_CHANNELS.PINK_INCOMING_SCALE, 'b12a:akeFixed',
  ({ fighter, channel, state, benchBypass }) => (!benchBypass && channel === 'fixed' ? akeFixedDamageScale(fighter, state) : 1), { priority: 20 });
registerRule(RULE_CHANNELS.PINK_INCOMING_SCALE, 'b12b:liumengHope',
  ({ fSide, state, benchBypass }) => (!benchBypass && fSide >= 0 && liumengHasHope(state, fSide) ? 0.75 : 1), { priority: 30 });
registerRule(RULE_CHANNELS.PINK_INCOMING_SCALE, 'b11a:bailuoPercent',
  ({ fighter, source, channel, state }) => (channel === 'percent' && source ? bailuoPercentDamageScale(fighter, source, state) : 1), { priority: 40 });

registerRule(RULE_CHANNELS.PINK_OUTGOING_SCALE, 'b14:weiyue',
  ({ source, state }) => weiyuePinkDamageMul(source, state), { priority: 10 });

// ---------------------------------------------------------------------------
// 7. Priority cap rules (`resolveTurnPriority`)
// ---------------------------------------------------------------------------
registerRule(RULE_CHANNELS.CAP_FOE_ATK_PRIORITY_ZERO, 'b10b:gelaorui',
  ({ fighter, state }) => gelaoruiFoeAtkPriCappedZero(fighter, state), { priority: 10 });

registerRule(RULE_CHANNELS.CAP_FOE_PRIORITY_TO_SELF, 'b11b:yingzheng',
  ({ self, foe, state }) => yingzhengCapsFoePriority(self, foe, state), { priority: 10 });
