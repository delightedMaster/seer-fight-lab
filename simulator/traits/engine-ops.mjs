// Batch 5 engine mechanisms: primitives and predicates that need engine hooks
// (rebirth, lethal-hit survival, heal block, timed shields, skill lockout, flags, power edits).
// Registered into PRIMITIVES / PREDICATES by install* so primitives.mjs / predicates.mjs stay small.
import {clearStageSign, addStage, STAT_KEYS} from '../effects/ops.mjs';
import {pickObservedStageKeys} from '../kernel/observed-reconcile.mjs';
import {STATUS_DEFS} from '../statuses.mjs';
import {bothDefenseValue} from './damage-r2-ops.mjs'; // batch 29 r2 (foe defence sum for fixed damage)

// Passive (hook-less) root nodes the trait validator must accept.
export const ENGINE_PASSIVE_OPS = new Set([
  'highAttack',
  'ignoreFoeUp',
  'permanentStatPct',
  'blockFoeStatUp',
  'ignoreDamageCap',
  'healMul',
  'speedBuildToHp',
  'glorySoul',
]);

// Hooks added by this batch (appended to HOOKS in traits/index.mjs).
// Batch 29 (step 3): hitCheck runs on the attacker before the hit roll, defendHit on the defender (see traitHitModifiers).
// Batch 29r2 (status): foeMiss runs on the defender when an attack misses it; stageCheck runs on each holder at the
// stage checkpoints (before each action and before the battle-phase end), see engine.mjs stageCheckpoint.
// Batch 29 r2 (damage): modifyDamage runs on the holder for every HP loss that is not an attack hit (fixed, percent,
// status ticks, recoil); skillCast runs on the user right after its PP is paid.
export const ENGINE_HOOKS = ['surviveLethal', 'beforeFoeSkill', 'modifyFoeOutgoing', 'hitCheck', 'defendHit', 'foeMiss', 'stageCheck', 'modifyDamage', 'skillCast', 'beforeSkill', 'afterAttackAttempt', 'turnOrder'];

// Attack categories (1 physical, 2 special). Category 4 is a status move.
const isAttackMove = move => Boolean(move) && [1, 2].includes(Number(move.Category));

// Batch 29: picks `count` distinct items with the battle RNG (same draw pattern as effect 626's pickSome).
function pickDistinct(items, count, random) {
  const pool = items.slice();
  const n = Math.min(count, pool.length);
  const chosen = [];
  for (let i = 0; i < n; i++) {
    const j = i + Math.floor(random() * (pool.length - i));
    const swap = pool[i]; pool[i] = pool[j]; pool[j] = swap;
    chosen.push(pool[i]);
  }
  return chosen;
}

// Conventions shared by the engine, the grammar and the docs.
export const REBIRTH_HP = 'full';               // rebirth restores HP to maxHp
export const FLAG_FOREVER = 1e9;                 // JSON-safe stand-in for "until consumed"

const round = ctx => ctx.state?.round ?? ctx.round ?? 0;
const who = (ctx, target) => (target === 'foe' ? ctx.foe : ctx.self);
const finite = (n, min = -Infinity) => { if (!Number.isFinite(n) || n < min) throw Error('魂印参数无效'); };
const integer = (n, min = 1) => { finite(n, min); if (!Number.isInteger(n)) throw Error('魂印整数参数无效'); };
const chanceOf = (node, ctx) => {
  const chance = node.chancePercent ?? 100;
  if (chance <= 0) return false;
  return chance >= 100 || ctx.random() * 100 < chance;
};

export function statUpCount(fighter) {
  let n = 0;
  for (const key of STAT_KEYS) if (fighter.stages[key] > 0) n++;
  return n;
}

export function isHealBlocked(fighter, state) {
  if (fighter.healBlockRound != null && fighter.healBlockRound === (state?.round ?? 0)) return true;
  // 帝皇之戎 (4950) 连诛：帝皇之戎在场时，位于场上的连诛携带者无法恢复体力
  if ((state?.boss ?? 0) === 0 && (fighter?.traitState?.['counter:lianzhu']?.n ?? 0) > 0
      && state?.fighters?.some(f => f && f !== fighter && f.hp > 0 && f.monsterId === 4950)) {
    return true;
  }
  return false;
}

/** Ends every timed shield/barrier whose last round has passed. Called from endTraitTurn. */
export function tickTimedShields(fighters, roundNumber) {
  for (const fighter of fighters) {
    const state = fighter.traitState;
    if (!state) continue;
    for (const key of Object.keys(state)) {
      const record = state[key];
      if (!record || typeof record !== 'object' || record.k !== 'tshield') continue;
      if (record.e && record.b === roundNumber) continue;
      record.l -= 1;
      if (record.l > 0) continue;
      const field = record.kind === 'barrier' ? 'barrier' : 'shield';
      // The pool is shared with other shield sources: remove at most what this grant could still hold.
      fighter[field] = Math.max(0, (fighter[field] ?? 0) - Math.min(fighter[field] ?? 0, record.points));
      delete state[key];
    }
  }
}

function setFlag(fighter, key, roundNumber) {
  if (!fighter.traitState) fighter.traitState = {};
  fighter.traitState[`flag:${key}`] = {k: 'flag', a: 1, p: 0, l: 0, b: roundNumber, e: 0};
}

export function installEnginePrimitives(PRIMITIVES) {
  Object.assign(PRIMITIVES, {
    rebirth(node, ctx) {
      if (ctx.approx) return false;
      const fighter = ctx.self;
      if (fighter.hp > 0) return false;
      if (!chanceOf(node, ctx)) return false;
      fighter.hp = fighter.maxHp;
      ctx.log(`${fighter.name} 重生，体力恢复至 ${fighter.hp}`);
      if (node.clearStages) {
        for (const side of [ctx.self, ctx.foe]) {
          const up = clearStageSign(side, 'up');
          const down = clearStageSign(side, 'down');
          if (up || down) ctx.log(`${side.name} 的能力提升与下降状态因重生被清除`);
        }
      }
      return true;
    },
    surviveLethal(node, ctx) {
      if (ctx.approx) return false;
      ctx.surviveKeep = Math.max(ctx.surviveKeep ?? 0, node.keep ?? 1);
      return true;
    },
    healBlock(node, ctx) {
      if (ctx.approx) return false;
      const victim = who(ctx, node.target ?? 'foe');
      if (victim.hp <= 0) return false;
      victim.healBlockRound = round(ctx);
      ctx.log(`${victim.name} 本回合无法通过技能恢复体力`);
      return true;
    },
    negateFoeSkill(node, ctx) {
      if (ctx.approx || !ctx.move) return false;
      if (node.scope === 'status' && Number(ctx.move.Category) !== 4) return false;
      if (!chanceOf(node, ctx)) return false;
      ctx.skillNegated = true;
      return true;
    },
    timedShield(node, ctx) {
      if (ctx.approx) return false;
      const holder = ctx.self;
      if (node.kind === 'barrier') ctx.addBarrier(holder, node.points);
      else ctx.addShield(holder, node.points);
      if (!holder.traitState) holder.traitState = {};
      let n = 0;
      while (holder.traitState[`tshield:${n}`]) n++;
      holder.traitState[`tshield:${n}`] = {
        k: 'tshield', a: 1, p: 0, l: node.turns, b: round(ctx), e: ctx.hook === 'turnEnd' ? 1 : 0,
        points: node.points, kind: node.kind === 'barrier' ? 'barrier' : 'shield',
      };
      return node.points > 0;
    },
    flagSet(node, ctx) {
      if (ctx.approx) return false;
      setFlag(ctx.self, node.key, round(ctx));
      return true;
    },
    flagClear(node, ctx) {
      if (ctx.approx) return false;
      const record = ctx.self.traitState?.[`flag:${node.key}`];
      if (!record || record.a !== 1) return false;
      delete ctx.self.traitState[`flag:${node.key}`];
      return true;
    },
    fixedPerStatUp(node, ctx) {
      const count = statUpCount(ctx.self);
      if (!count) return false;
      return PRIMITIVES.dealDamage({op: 'dealDamage', fixed: node.perStat * count, channel: 'fixed', target: 'foe'}, ctx);
    },
    powerPct(node, ctx) {
      const factor = 1 + node.pct / 100;
      if (ctx.approx) ctx.outgoingMul *= factor;
      else ctx.power *= factor;
      return factor !== 1;
    },
    powerAddRandom(node, ctx) {
      const move = ctx.move;
      if (!move || ![1, 2].includes(Number(move.Category)) || !(ctx.power > 0)) return false;
      if (ctx.approx) { ctx.outgoingMul *= (ctx.power + (node.min + node.max) / 2) / ctx.power; return true; }
      const extra = node.min + Math.floor(ctx.random() * (node.max - node.min + 1));
      ctx.power += extra;
      ctx.log(`特性：技能威力 +${extra}`);
      return true;
    },
    foePowerPct(node, ctx) {
      const factor = 1 + node.pct / 100;
      if (ctx.approx) { ctx.foePowerMul = (ctx.foePowerMul ?? 1) * factor; return factor !== 1; }
      if (!ctx.strike) return false;
      ctx.strike.power *= factor;
      return factor !== 1;
    },
    flatIncoming(node, ctx) {
      if (ctx.approx) return node.n !== 0;
      ctx.incomingFlat = (ctx.incomingFlat ?? 0) + node.n;
      return node.n !== 0;
    },
    highAttack() { return false; },
    ignoreFoeUp() { return false; },
    // --- batch 29 (step 3) -----------------------------------------------------------------------------------
    // hitCheck (attacker): the attack cannot miss. Read by traitHitModifiers; the engine skips the hit roll.
    mustHitTrait(node, ctx) { ctx.mustHit = true; return true; },
    // defendHit (defender): adds a dodge chance (percent) against this attack. Attack categories only.
    dodgeChance(node, ctx) {
      if (!isAttackMove(ctx.move)) return false;
      ctx.dodgePct = (ctx.dodgePct ?? 0) + node.pct;
      return node.pct !== 0;
    },
    // defendHit (defender): changes the attacker's hit chance by a number of percentage points.
    foeHitDelta(node, ctx) {
      ctx.hitDelta = (ctx.hitDelta ?? 0) + node.delta;
      return node.delta !== 0;
    },
    // Lowers every PP of the foe's moves (never below 0). Only the real battle changes PP.
    reducePP(node, ctx) {
      if (ctx.approx) return false;
      if (!chanceOf(node, ctx)) return false;
      let changed = false;
      for (const slot of ctx.foe.moves ?? []) {
        const before = slot.pp;
        slot.pp = Math.max(0, slot.pp - node.n);
        changed = changed || slot.pp !== before;
      }
      if (changed) ctx.log(`${ctx.foe.name} 的所有技能 PP 减少 ${node.n} 点`);
      return changed;
    },
    // Random stat change on one side: `count` distinct stats (battle RNG) move by delta.
    randomStage(node, ctx) {
      if (ctx.approx) return false;
      const fighter = node.target === 'foe' ? ctx.foe : ctx.self;
      const keys = pickObservedStageKeys(ctx, fighter, STAT_KEYS, node.count, node.delta);
      let changed = false;
      for (const key of keys) {
        if (node.delta < 0 && (!ctx.canStage(fighter, node.delta) || ctx.blocksStatDown?.(fighter))) continue;
        if (node.delta > 0 && !ctx.canStage(fighter, node.delta)) continue;
        const before = fighter.stages[key];
        addStage(fighter, key, node.delta);
        changed = changed || fighter.stages[key] !== before;
      }
      if (changed) ctx.log(`${fighter.name} 的 ${keys.length} 项能力随机变化 ${node.delta > 0 ? '+' : ''}${node.delta}`);
      return changed;
    },
    // Random mirror: the same `count` stats move by delta on the foe and by -delta on the user.
    // A stat the foe cannot lower (immunity) is skipped on both sides.
    randomMirror(node, ctx) {
      if (ctx.approx) return false;
      const keys = pickObservedStageKeys(ctx, ctx.foe, STAT_KEYS, node.count, node.delta, {pairedTarget: ctx.self, pairedDelta: -node.delta});
      let changed = false;
      for (const key of keys) {
        if (node.delta < 0 && (!ctx.canStage(ctx.foe, node.delta) || ctx.blocksStatDown?.(ctx.foe))) continue;
        if (node.delta > 0 && !ctx.canStage(ctx.foe, node.delta)) continue;
        const foeBefore = ctx.foe.stages[key];
        const selfBefore = ctx.self.stages[key];
        addStage(ctx.foe, key, node.delta);
        if (ctx.canStage(ctx.self, -node.delta)) addStage(ctx.self, key, -node.delta);
        changed = changed || ctx.foe.stages[key] !== foeBefore || ctx.self.stages[key] !== selfBefore;
      }
      if (changed) ctx.log(`${ctx.self.name} 与对手的能力随机对应变化`);
      return changed;
    },
    // Heals a fraction of the HP the user has lost (1/fraction of missing HP).
    healMissing(node, ctx) {
      const fighter = ctx.self;
      const amount = Math.floor((fighter.maxHp - fighter.hp) / node.fraction);
      if (ctx.approx) { ctx.healTotal = (ctx.healTotal ?? 0) + Math.max(0, amount); return amount > 0; }
      const gained = ctx.heal(fighter, amount);
      if (gained) ctx.log(`${fighter.name} 因特性恢复 ${gained} 点体力`);
      return gained > 0;
    },
    // onKo: lowers the killer's HP to at most `hp` (the KO'd holder's soul).
    capFoeHp(node, ctx) {
      if (ctx.approx) return false;
      if (ctx.foe.hp <= node.hp) return false;
      ctx.foe.hp = node.hp;
      ctx.log(`${ctx.foe.name} 的体力被特性降为 ${node.hp} 点`);
      return true;
    },
    // --- batch 29 (step 5) -----------------------------------------------------------------------------------
    // modifyIncoming (holder): incoming damage falls by `pct` for each `per`% of max HP the holder has lost, capped.
    mulIncomingPerMissing(node, ctx) {
      const cut = Math.min(node.cap ?? 100, missingSteps(ctx.self, node.per) * node.pct);
      if (cut <= 0) return false;
      ctx.incomingMul *= 1 - cut / 100;
      return true;
    },
    // modifyOutgoing (holder): crit-rate points rise by `pct` for each `per`% of max HP the holder has lost, capped.
    critPerMissing(node, ctx) {
      if (ctx.approx) return false;
      const bonus = Math.min(node.cap ?? 100, missingSteps(ctx.self, node.per) * node.pct);
      if (bonus <= 0) return false;
      ctx.critBonus = (ctx.critBonus ?? 0) + bonus / 100;
      return true;
    },
    // Fixed damage to the foe whose size follows the user: max HP, lost HP, or speed stage count.
    dealFixedScaled(node, ctx) {
      // Batch 29 r2: 'foeBothDefenses' takes a percent of the foe's defence + special defence (the foe is the target).
      const amount = node.source === 'foeBothDefenses'
        ? Math.floor((bothDefenseValue(ctx.foe) * node.pct) / 100)
        : scaledAmount(ctx.self, node);
      if (amount <= 0) return false;
      return PRIMITIVES.dealDamage({op: 'dealDamage', fixed: amount, channel: 'fixed', target: 'foe'}, ctx);
    },
    // Sets the foe's current HP to the user's current HP (only while the foe is alive).
    setFoeHpToSelf(node, ctx) {
      if (ctx.approx || ctx.foe.hp <= 0 || ctx.foe.hp === ctx.self.hp) return false;
      ctx.foe.hp = ctx.self.hp;
      ctx.log(`${ctx.foe.name} 的体力被特性调整为 ${ctx.self.hp} 点`);
      return true;
    },
    // Inflicts one status drawn uniformly from RANDOM_STATUS (battle RNG); the chance roll comes first.
    inflictRandom(node, ctx) {
      if (ctx.approx) return false;
      const chance = node.chance ?? 100;
      if (chance <= 0) return false;
      if (chance < 100 && ctx.random() * 100 >= chance) return false;
      const status = RANDOM_STATUS[Math.floor(ctx.random() * RANDOM_STATUS.length)];
      return PRIMITIVES.inflict({op: 'inflict', target: 'foe', status, chance: 100}, ctx);
    },
  });
  installStatusPrimitives(PRIMITIVES);
}

// --- batch 29r2 (status and ability events) ----------------------------------------------------------------------------
// Stage snapshots live in the holder's traitState: SNAP_ROUND is written at the holder's turnStart (baseline for the
// battle-phase end checks of 108 / 113); SNAP_CHECK is written at each stage checkpoint (baseline for 110 / 163).
// Both records are inert (a = 0) and hold only plain numbers, so cloneTraitState copies them unchanged.
const SNAP_ROUND = 'snap:round';
const SNAP_CHECK = 'snap:check';
const QUEUE_CUT = 'queue:foeCut';
const zeroStages = () => Object.fromEntries(STAT_KEYS.map(key => [key, 0]));
const copyStages = fighter => Object.fromEntries(STAT_KEYS.map(key => [key, fighter.stages[key] ?? 0]));
function putSnap(fighter, key, value) {
  if (!fighter.traitState) fighter.traitState = {};
  fighter.traitState[key] = {k: 'snap', a: 0, p: 0, l: 0, b: 0, e: 0, v: value};
}
const isStatusName = name => Object.values(STATUS_DEFS).some(def => def.name === name);

// True when a trait list holds a node for `hook`, including nodes inside conditionals and durations. Used by the engine
// to skip stage checkpoints for holders whose souls never read stage changes.
export function traitsHaveHook(nodes, hook) {
  if (!Array.isArray(nodes)) return false;
  return nodes.some(node => node?.hook === hook || traitsHaveHook(node?.then, hook)
    || traitsHaveHook(node?.else, hook) || traitsHaveHook(node?.actions, hook));
}

function installStatusPrimitives(PRIMITIVES) {
  // Inflicts `status` with `chance` percent (battle RNG drawn only when chance < 100), same ordering as inflict.
  const rollInflict = (status, chance, ctx) => {
    if (chance <= 0) return false;
    if (chance < 100 && ctx.random() * 100 >= chance) return false;
    return PRIMITIVES.inflict({op: 'inflict', target: 'foe', status, chance: 100}, ctx);
  };
  Object.assign(PRIMITIVES, {
    // turnStart (holder): records the foe's stage levels at the start of the round.
    snapRoundStages(node, ctx) {
      if (ctx.approx) return false;
      putSnap(ctx.self, SNAP_ROUND, copyStages(ctx.foe));
      return false;
    },
    // stageCheck (holder, first node of a checkpoint list): diffs both sides against the previous checkpoint and stores
    // the diff in ctx.stageDiff for the nodes after it. foeRaised counts foe stats whose level rose (one per stat).
    // selfDropped maps holder stats whose level fell to the amount fallen. actorIsFoe is true when the foe made the change
    // since the previous checkpoint (the engine passes it in).
    captureStages(node, ctx) {
      if (ctx.approx) return false;
      const holder = ctx.self, foe = ctx.foe;
      const prev = holder.traitState?.[SNAP_CHECK]?.v ?? {self: zeroStages(), foe: zeroStages()};
      const foeRaised = STAT_KEYS.filter(key => foe.stages[key] > prev.foe[key]).length;
      const selfDropped = Object.fromEntries(STAT_KEYS
        .filter(key => holder.stages[key] < prev.self[key])
        .map(key => [key, prev.self[key] - holder.stages[key]]));
      ctx.stageDiff = {foeRaised, selfDropped, actorIsFoe: ctx.actorIsFoe === true};
      putSnap(holder, SNAP_CHECK, {self: copyStages(holder), foe: copyStages(foe)});
      return false;
    },
    // stageCheck: each foe stat raised since the last checkpoint grants one immunity to the next attack damage.
    grantFoeRaiseImmunity(node, ctx) {
      if (ctx.approx) return false;
      const hits = ctx.stageDiff?.foeRaised ?? 0;
      if (hits <= 0) return false;
      ctx.grantAttackDamageImmune(ctx.self, {hits});
      return true;
    },
    // stageCheck: a holder stat the foe lowered (foe acted since the last checkpoint) is lowered on the foe by the same amount.
    reflectSelfDrops(node, ctx) {
      if (ctx.approx) return false;
      const drops = ctx.stageDiff;
      if (!drops?.actorIsFoe) return false;
      let changed = false;
      for (const [key, amount] of Object.entries(drops.selfDropped)) {
        if (!ctx.canStage(ctx.foe, -amount) || ctx.blocksStatDown?.(ctx.foe)) continue;
        addStage(ctx.foe, key, -amount);
        changed = true;
      }
      if (changed) ctx.log(`${ctx.self.name} 反弹能力下降，${ctx.foe.name} 的能力等级同样降低`);
      return changed;
    },
    // afterAttack: chance = base + per for each foe stat whose level is positive (the chance is capped at 100).
    inflictPerFoeStatUp(node, ctx) {
      if (ctx.approx) return false;
      const ups = STAT_KEYS.filter(key => ctx.foe.stages[key] > 0).length;
      return rollInflict(node.status, Math.min(100, node.base + node.per * ups), ctx);
    },
    // afterSkill: moves every positive foe stage to the holder (as effect 85 does) and records that it happened.
    absorbStatUps(node, ctx) {
      if (ctx.approx) return false;
      let moved = false;
      const canBoostSelf = ctx.canStage(ctx.self, 1);
      for (const key of STAT_KEYS) {
        const up = ctx.foe.stages[key];
        if (!(up > 0)) continue;
        if (canBoostSelf) addStage(ctx.self, key, up);
        ctx.foe.stages[key] = 0;
        moved = true;
      }
      ctx.absorbedStatUps = moved;
      if (moved) ctx.log(canBoostSelf ? `${ctx.self.name} 吸收了 ${ctx.foe.name} 的能力提升` : `${ctx.foe.name} 的能力提升被移除（${ctx.self.name} 无法进行能力提升）`);
      return moved;
    },
    // afterSkill, after absorbStatUps in the same list: only when that node absorbed something.
    inflictIfAbsorbed(node, ctx) {
      if (ctx.approx || !ctx.absorbedStatUps) return false;
      return rollInflict(node.status, node.chance, ctx);
    },
    // afterAttack / afterSkill: one pending foe HP cut for the holder's next battle-phase end.
    queueFoeCut(node, ctx) {
      if (ctx.approx) return false;
      if (!ctx.self.traitState) ctx.self.traitState = {};
      const slot = node.key ? `queue:${node.key}` : QUEUE_CUT;
      const rec = ctx.self.traitState[slot] ?? {k: 'queue', a: 0, p: 0, l: 0, b: 0, e: 0, n: 0};
      rec.n += 1;
      ctx.self.traitState[slot] = rec;
      return true;
    },
    // turnEnd: applies every queued cut in turn (default: trueDamage of fractionOfCurrent; optional of:'max', channel:'fixed').
    flushFoeCuts(node, ctx) {
      if (ctx.approx) return false;
      const slot = node.key ? `queue:${node.key}` : QUEUE_CUT;
      const rec = ctx.self.traitState?.[slot];
      if (!rec?.n) return false;
      delete ctx.self.traitState[slot];
      const field = node.of === 'max' ? 'fractionOfMax' : 'fractionOfCurrent';
      const channel = node.channel ?? 'trueDamage';
      let any = false;
      for (let i = 0; i < rec.n && ctx.foe.hp > 0; i++) {
        any = PRIMITIVES.dealDamage({op: 'dealDamage', target: 'foe', channel, [field]: node.fraction}, ctx) || any;
      }
      return any;
    },
    // (#37) Reverse foe positive stat stages into negative stages, respecting stat-down immunity.
    reverseFoeStatUp(node, ctx) {
      if (ctx.approx) return false;
      let changed = false;
      let blocked = false;
      for (const key of STAT_KEYS) {
        const up = ctx.foe.stages[key];
        if (!(up > 0)) continue;
        const delta = -2 * up;
        if (!ctx.canStage(ctx.foe, delta) || ctx.blocksStatDown?.(ctx.foe)) {
          blocked = true;
          continue;
        }
        addStage(ctx.foe, key, delta);
        changed = true;
      }
      if (blocked) ctx.log(`${ctx.foe.name} 免疫能力下降，部分翻转未生效`);
      if (changed) ctx.log(`${ctx.foe.name} 的能力提升被特性翻转`);
      return changed;
    },
    // (#37) Cap incoming attack or non-attack damage at `node.max`.
    damageCap(node, ctx) {
      ctx.damageCap = Math.min(ctx.damageCap ?? Infinity, node.max);
      return true;
    },
    blockFoeStatUp() { return false; },
    ignoreDamageCap() { return false; },
    healMul() { return false; },
    speedBuildToHp() { return false; },
    glorySoul() { return false; },
    immuneReflectDamage(node, ctx) {
      ctx.incomingMul = 0;
      ctx.damageCap = 0;
      if (!ctx.approx && !ctx.reflected && ctx.source && ctx.source !== ctx.self && ctx.source.hp > 0 && (ctx.damageAmount ?? 0) > 0) {
        const bounced = ctx.damage(ctx.source, ctx.damageAmount, {channel: 'fixed', source: ctx.self, reflected: true});
        ctx.log?.(bounced > 0 ? `${ctx.self.name} 免疫并反弹 ${bounced} 点固定伤害` : `${ctx.self.name} 免疫了固定伤害`);
      }
      return true;
    },
  });
}

function installStatusPredicates(PREDICATES) {
  Object.assign(PREDICATES, {
    // The foe's stage levels differ from the holder's round-start snapshot (net, per stat).
    foeStageChangedRound(node, ctx) {
      const snap = ctx.self.traitState?.[SNAP_ROUND]?.v;
      return Boolean(snap) && STAT_KEYS.some(key => ctx.foe.stages[key] !== snap[key]);
    },
    // A foe stat that was negative at round start is no longer negative (net, per stat).
    foeDownRemovedRound(node, ctx) {
      const snap = ctx.self.traitState?.[SNAP_ROUND]?.v;
      return Boolean(snap) && STAT_KEYS.some(key => snap[key] < 0 && ctx.foe.stages[key] >= 0);
    },
  });
}

// Statuses that inflictRandom may pick: the same ten the closed grammar can inflict.
export const RANDOM_STATUS = ['中毒', '冻伤', '烧伤', '流血', '麻痹', '疲惫', '害怕', '睡眠', '石化', '混乱'];
const missingSteps = (fighter, per) => Math.floor(((fighter.maxHp - fighter.hp) * 100) / (fighter.maxHp * per));
const scaledAmount = (fighter, node) => {
  if (node.source === 'selfSpdStage') return Math.max(0, fighter.stages?.spd ?? 0) * node.per;
  const base = node.source === 'selfMax' ? fighter.maxHp : fighter.maxHp - fighter.hp;
  return Math.floor((base * node.pct) / 100);
};
const COMPARE = {lt: (a, b) => a < b, gt: (a, b) => a > b, eq: (a, b) => a === b, lte: (a, b) => a <= b, gte: (a, b) => a >= b};
const compareValue = (node, left, right) => COMPARE[node.compare ?? 'lt'](left, right);

export function validateEnginePrimitive(node) {
  switch (node.op) {
    case 'rebirth': if (node.chancePercent != null) { finite(node.chancePercent, 0); if (node.chancePercent > 100) throw Error('重生概率无效'); } break;
    case 'surviveLethal': if (node.keep != null) integer(node.keep, 1); break;
    case 'negateFoeSkill':
      if (!['status', 'all'].includes(node.scope)) throw Error('技能失效范围无效');
      if (node.chancePercent != null) { finite(node.chancePercent, 0); if (node.chancePercent > 100) throw Error('技能失效概率无效'); }
      break;
    case 'timedShield': integer(node.points, 1); integer(node.turns, 1); if (node.kind != null && !['shield', 'barrier'].includes(node.kind)) throw Error('护盾类型无效'); break;
    case 'flagSet': case 'flagClear': if (typeof node.key !== 'string' || !/^[A-Za-z][\w-]*$/.test(node.key)) throw Error('标记名无效'); break;
    case 'fixedPerStatUp': finite(node.perStat, Number.MIN_VALUE); break;
    case 'powerPct': case 'foePowerPct': finite(node.pct, -100); break;
    case 'powerAddRandom': integer(node.min, 0); integer(node.max, node.min); break;
    case 'flatIncoming': finite(node.n, 0); break;
    case 'dodgeChance': finite(node.pct, 0); if (node.pct > 100) throw Error('闪避概率无效'); break;
    case 'foeHitDelta': finite(node.delta, -100); if (node.delta > 100) throw Error('命中修正无效'); break;
    case 'reducePP': integer(node.n, 1); if (node.chancePercent != null) { finite(node.chancePercent, 0); if (node.chancePercent > 100) throw Error('PP 概率无效'); } break;
    case 'randomStage': case 'randomMirror':
      integer(node.count, 1); if (node.count > STAT_KEYS.length) throw Error('随机能力项数无效');
      if (!Number.isInteger(node.delta) || node.delta === 0) throw Error('随机能力变化幅度无效');
      if (node.op === 'randomStage' && node.target != null && !['self', 'foe'].includes(node.target)) throw Error('随机能力对象无效');
      break;
    case 'healMissing': if (!(Number.isFinite(node.fraction) && node.fraction > 0)) throw Error('损失体力比例无效'); break;
    case 'capFoeHp': integer(node.hp, 0); break;
    case 'mulIncomingPerMissing': case 'critPerMissing':
      integer(node.per, 1); finite(node.pct, 0);
      if (node.cap != null && (!Number.isFinite(node.cap) || node.cap <= 0 || node.cap > 100)) throw Error('比例上限无效');
      break;
    case 'dealFixedScaled':
      if (!['selfMax', 'selfMissing', 'selfSpdStage', 'foeBothDefenses'].includes(node.source)) throw Error('固定伤害基数无效');
      if (node.source === 'selfSpdStage') integer(node.per, 1); else finite(node.pct, 0);
      break;
    case 'inflictRandom':
      if (node.chance != null && (!Number.isFinite(node.chance) || node.chance <= 0 || node.chance > 100)) throw Error('随机异常概率无效');
      break;
    case 'inflictPerFoeStatUp':
      if (!isStatusName(node.status)) throw Error('异常状态无效');
      finite(node.base, 0); finite(node.per, 0);
      if (node.base > 100) throw Error('异常概率无效');
      break;
    case 'inflictIfAbsorbed':
      if (!isStatusName(node.status)) throw Error('异常状态无效');
      if (!Number.isFinite(node.chance) || node.chance <= 0 || node.chance > 100) throw Error('异常概率无效');
      break;
    case 'queueFoeCut':
      if (node.key != null && (typeof node.key !== 'string' || !/^[A-Za-z][\w-]*$/.test(node.key))) throw Error('队列名无效');
      break;
    case 'flushFoeCuts':
      integer(node.fraction, 1);
      if (node.key != null && (typeof node.key !== 'string' || !/^[A-Za-z][\w-]*$/.test(node.key))) throw Error('队列名无效');
      if (node.of != null && !['current', 'max'].includes(node.of)) throw Error('比例基数无效');
      if (node.channel != null && !['fixed', 'trueDamage'].includes(node.channel)) throw Error('伤害类型无效');
      break;
    case 'damageCap': finite(node.max, 0); break;
    case 'healMul': finite(node.pct, -100); break;
    case 'glorySoul':
      integer(node.cap, 1);
      if (node.noConsumeFifthAtMax != null && typeof node.noConsumeFifthAtMax !== 'boolean') throw Error('神耀魂印参数无效');
      break;
    default: break;
  }
}

export function installEnginePredicates(PREDICATES) {
  Object.assign(PREDICATES, {
    damagedThisRound(node, ctx) {
      const fighter = node.who === 'foe' ? ctx.foe : ctx.self;
      const hurt = fighter.hpLostRound != null && fighter.hpLostRound === round(ctx);
      return (node.present ?? true) ? hurt : !hurt;
    },
    flag(node, ctx) {
      const record = ctx.self.traitState?.[`flag:${node.key}`];
      const on = Boolean(record && record.a === 1);
      return (node.present ?? true) ? on : !on;
    },
    previousTriggered(node, ctx) { return ctx.lastTriggered === true; },
    attackFailedCrit(node, ctx) { return !(ctx.crit && ctx.dealt > 0); },
    // --- batch 29 (step 3) -----------------------------------------------------------------------------------
    attackMove(node, ctx) { return isAttackMove(ctx.move); },
    statusMove(node, ctx) { return Boolean(ctx.move) && Number(ctx.move.Category) === 4; },
    moveCategory(node, ctx) { return Boolean(ctx.move) && Number(ctx.move.Category) === node.value; },
    movePriorityAbove(node, ctx) { return Number(ctx.move?.Priority ?? 0) > node.n; },
    foeHpBelowFlat(node, ctx) { return ctx.foe.hp < node.n; },
    foeHpBelowOwnMax(node, ctx) { return ctx.foe.hp < ctx.self.maxHp / node.fraction; },
    // Round number of the battle. Approx callers pass nextRound, so the round being predicted is `round`.
    battleRound(node, ctx) { return (ctx.approx ? (ctx.round ?? 0) : (ctx.state?.round ?? ctx.round ?? 0)) === node.n; },
    anyOf(node, ctx) { return node.of.some(p => PREDICATES[p.op]?.(p, ctx) === true); },
    // --- batch 29 (step 5) -----------------------------------------------------------------------------------
    // Damage this strike dealt (afterAttack / afterAttackDamage / afterHit contexts).
    dealtDamage(node, ctx) { return compareValue(node, ctx.dealt ?? 0, node.value); },
    foeHpAboveFlat(node, ctx) { return ctx.foe.hp > node.n; },
    // Every n-th round (n, 2n, 3n, ...). Approximations read the round about to be played, as battleRound does.
    roundEvery(node, ctx) {
      const round = ctx.approx ? (ctx.round ?? 0) : (ctx.state?.round ?? ctx.round ?? 0);
      return round > 0 && round % node.n === 0;
    },
    // Incoming attack damage (set on modifyIncoming contexts before the trait runs): against a value, or against a
    // fraction of the holder's current HP.
    incomingCompare(node, ctx) {
      const line = node.fraction != null ? ctx.self.hp / node.fraction : node.value;
      return compareValue(node, ctx.incoming ?? 0, line);
    },
    // (#37) Attack red damage dealt by the holder this round (0 when no attack dealt HP loss).
    roundAttackDealt(node, ctx) {
      const cur = round(ctx);
      const dealt = ctx.self.roundAtkDealt?.r === cur ? ctx.self.roundAtkDealt.n : 0;
      return compareValue(node, dealt, node.value);
    },
    // (#37) True when the holder's Category 4 skill failed/was negated this round.
    statusSkillFailedRound(node, ctx) {
      const failed = ctx.self.statusFailedRound != null && ctx.self.statusFailedRound === round(ctx);
      return (node.present ?? true) ? failed : !failed;
    },
    // (#37) True when the holder's current skill triggered a skill heal (afterSkill).
    usedHealSkill(node, ctx) {
      return Boolean(ctx.usedHealSkill);
    },
    damageChannel(node, ctx) {
      return ctx.channel === node.value;
    },
  });
  installStatusPredicates(PREDICATES);
}

export function validateEnginePredicate(node) {
  if (node.op === 'flag' && (typeof node.key !== 'string' || !/^[A-Za-z][\w-]*$/.test(node.key))) throw Error('标记名无效');
  if (['damagedThisRound', 'flag', 'statusSkillFailedRound'].includes(node.op) && node.present != null && typeof node.present !== 'boolean') throw Error('条件参数无效');
  switch (node.op) {
    case 'moveCategory': if (![1, 2, 4].includes(node.value)) throw Error('招式类别条件无效'); break;
    case 'movePriorityAbove': integer(node.n, 0); break;
    case 'foeHpBelowFlat': integer(node.n, 1); break;
    case 'foeHpBelowOwnMax': if (!(Number.isFinite(node.fraction) && node.fraction > 0)) throw Error('体力条件分母无效'); break;
    case 'battleRound': integer(node.n, 0); break;
    case 'anyOf':
      if (!Array.isArray(node.of) || !node.of.length || !node.of.every(p => p && typeof p.op === 'string')) throw Error('或条件参数无效');
      break;
    case 'dealtDamage':
    case 'roundAttackDealt':
      if (!Number.isFinite(node.value) || node.value < 0) throw Error('伤害条件阈值无效');
      if (!Object.hasOwn(COMPARE, node.compare ?? 'lt')) throw Error('伤害条件比较符无效');
      break;
    case 'foeHpAboveFlat': integer(node.n, 0); break;
    case 'roundEvery': integer(node.n, 1); break;
    case 'incomingCompare':
      if ((node.value != null) === (node.fraction != null)) throw Error('受伤条件须且只能指定一项');
      if (node.value != null && (!Number.isFinite(node.value) || node.value < 0)) throw Error('受伤条件阈值无效');
      if (node.fraction != null && (!Number.isFinite(node.fraction) || node.fraction <= 0)) throw Error('受伤条件分母无效');
      if (!Object.hasOwn(COMPARE, node.compare ?? 'lt')) throw Error('受伤条件比较符无效');
      break;
    case 'damageChannel':
      if (!['fixed', 'percent', 'trueDamage', 'direct'].includes(node.value)) throw Error('伤害渠道无效');
      break;
    default: break;
  }
}
