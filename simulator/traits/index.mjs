// Trait interpreter. Skill effect ids dispatch into the skill registry; primitives stay generic.
import {SKILL_EFFECTS, invokeSkillEffect} from '../effects/registry.mjs';
import {testPredicate, PREDICATES, validatePredicate} from './predicates.mjs';
import {PRIMITIVES, knownPrimitive, validatePrimitive} from './primitives.mjs';
import {parseEffects} from '../effects/validation.mjs';
import {ENGINE_HOOKS, ENGINE_PASSIVE_OPS, tickTimedShields} from './engine-ops.mjs';
import {STATEFUL_HOOKS} from './stateful-ops.mjs';
import {RULE_CHANNELS, hasBattleRule, queryRuleAny} from '../kernel/rule-center.mjs';
export {traitsForIcons, indexTraitEffectMap} from './effect-map.mjs';
export {PREDICATES} from './predicates.mjs';
export {PRIMITIVES} from './primitives.mjs';

export const HOOKS = ['onBattleStart', 'onDeploy', 'onEntry', 'turnStart', 'actionStart', 'priority', 'onSkillHit', 'modifyOutgoing', 'modifyIncoming', 'afterSkill', 'afterAttackDamage', 'afterAttack', 'afterHit', 'onDamaged', 'afterDamage', 'actionEnd', 'extraAction', 'afterFoeAction', 'battlePhaseEnd', 'turnEnd', 'roundEndBeforeTick', 'roundEndAfterTick', 'unbeatenEnd', 'onKo', 'onDefeated', 'onSwitchOut', ...ENGINE_HOOKS, ...STATEFUL_HOOKS];

// nextTurns (batch 29 round 2): the next N full rounds, armed by the trigger. Re-arming while active extends the window.
const DURATION_KIND = {thisTurn: 'this', nextTurn: 'next', nextTurns: 'nexts', nTurns: 'turns', nTimes: 'times'};

function nodePath(prefix, index) {
  return prefix ? `${prefix}/${index}` : String(index);
}

function durationOf(node) {
  const raw = node.duration;
  const flag = (value) => value === true;
  if (typeof raw === 'string') return {kind: raw, n: node.n, rearm: flag(node.rearm), refresh: flag(node.refresh)};
  if (raw && typeof raw === 'object') return {
    kind: raw.kind || raw.type,
    n: raw.n ?? node.n,
    rearm: flag(raw.rearm) || flag(node.rearm),
    refresh: flag(raw.refresh) || flag(node.refresh),
  };
  return null;
}

function isConditional(node) {
  return Array.isArray(node.if);
}

function isPassive(node) {
  if (isConditional(node)) return [...node.then ?? [], ...node.else ?? []].length>0 && [...node.then ?? [], ...node.else ?? []].every(isPassive);
  return node.op === 'immuneStatus' || node.op === 'immuneFoeCrit' || node.op === 'mustCrit' || node.op === 'permanentStat' || ENGINE_PASSIVE_OPS.has(node.op) || (typeof node.op === 'string' && node.op.endsWith('Passive'));
}

export function validateTraits(traits, prefix = '特性') {
  if (!Array.isArray(traits)) throw Error(`${prefix}须为数组`);
  traits.forEach((node, index) => validateNode(node, `${prefix}[${index}]`, true));
}

function validateNode(node, label, root) {
  if (!node || typeof node !== 'object') throw Error(`${label}无效`);
  if (node.hook != null && !HOOKS.includes(node.hook)) throw Error(`${label}的时点无效`);
  const forms = [isConditional(node), Boolean(durationOf(node)), node.op != null, node.effectId != null].filter(Boolean);
  if (forms.length !== 1) throw Error(`${label}须是条件、持续、原语或技能效果之一`);
  if (root && !node.hook && !isPassive(node)) throw Error(`${label}缺少时点`);
  if (isConditional(node)) {
    if (!node.if.length) throw Error(`${label}的条件为空`);
    for (const pred of node.if) {
      if (!PREDICATES[pred?.op]) throw Error(`${label}的谓词无效`);
      validatePredicate(pred);
    }
    validateList(node.then, `${label}.then`);
    if (node.else) validateList(node.else, `${label}.else`);
    return;
  }
  const duration = durationOf(node);
  if (duration) {
    if (!DURATION_KIND[duration.kind]) throw Error(`${label}的持续类型无效`);
    if ((duration.kind === 'nTurns' || duration.kind === 'nTimes' || duration.kind === 'nextTurns') && (!Number.isInteger(duration.n) || duration.n <= 0)) throw Error(`${label}的持续次数无效`);
    validateList(node.actions, `${label}.actions`);
    return;
  }
  if (node.effectId != null) {
    if (!SKILL_EFFECTS.has(node.effectId)) throw Error(`${label}的技能效果 ${node.effectId} 未注册`);
    if (node.args != null && !Array.isArray(node.args)) throw Error(`${label}的效果参数无效`);
    parseEffects({SideEffect: [node.effectId], SideEffectArg: node.args ?? []});
    return;
  }
  if (!knownPrimitive(node.op)) throw Error(`${label}的原语无效`);
  validatePrimitive(node);
}

function validateList(nodes, label) {
  if (!Array.isArray(nodes)) throw Error(`${label}须为数组`);
  nodes.forEach((node, index) => validateNode(node, `${label}[${index}]`, false));
}

function ensureState(fighter) {
  if (!fighter.traitState) fighter.traitState = {};
  return fighter.traitState;
}

function startDuration(node, ctx, path) {
  const duration = durationOf(node);
  const kind = DURATION_KIND[duration.kind];
  const state = ensureState(ctx.self);
  // nexts (N rounds from the next round): `l` counts the round ends still to pass. While the window is active, a
  // re-arm in round t covers rounds t..t+N, so the count becomes at least N+1 (union, never stacked).
  if (kind === 'nexts' && state[path]?.a === 1) {
    state[path].l = Math.max(state[path].l, duration.n + 1);
    return state[path];
  }
  const record = {k: kind, a: 1, p: 0, l: duration.n ?? 1, b: ctx.state?.round ?? 0, e: (ctx.hook === 'turnEnd' || ctx.hook === 'battlePhaseEnd') ? 1 : 0};
  if (kind === 'next' || kind === 'nexts') {
    record.a = 0;
    record.p = 1;
    record.l = kind === 'next' ? 1 : duration.n;
  }
  state[path] = record;
  return record;
}

function startDurationParsed(duration, ctx, path) {
  const kind = duration.code;
  const state = ensureState(ctx.self);
  if (kind === 'nexts' && state[path]?.a === 1) {
    state[path].l = Math.max(state[path].l, duration.n + 1);
    return state[path];
  }
  const record = {k: kind, a: 1, p: 0, l: duration.n ?? 1, b: ctx.state?.round ?? 0, e: (ctx.hook === 'turnEnd' || ctx.hook === 'battlePhaseEnd') ? 1 : 0};
  if (kind === 'next' || kind === 'nexts') {
    record.a = 0;
    record.p = 1;
    record.l = kind === 'next' ? 1 : duration.n;
  }
  state[path] = record;
  return record;
}

const KIND_PRIM = 0;
const KIND_EFFECT = 1;
const KIND_COND = 2;
const KIND_DURATION = 3;

const _compiledTraitsCache = new WeakMap();
let _lastCompiledTraits0 = null;
let _lastCompiled0 = null;
let _lastCompiledTraits1 = null;
let _lastCompiled1 = null;

const PURE_NOOP_EMIT_OPS = new Set(['immuneStatus', 'immuneFoeCrit', 'permanentStat', 'permanentStatPct']);

function compileNodeList(nodes, prefix, hooks, opsDict, durationPathsOut) {
  if (!Array.isArray(nodes) || nodes.length === 0) return null;
  const out = new Array(nodes.length);
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    const path = prefix ? `${prefix}/${i}` : String(i);
    if (!node || typeof node !== 'object') {
      out[i] = null;
      continue;
    }
    const hook = node.hook ?? null;
    if (hook) hooks.add(hook);
    if (node.op) opsDict[node.op] = true;

    const rawDur = durationOf(node);
    if (rawDur) {
      const subDurPaths = [path];
      const actionNodes = compileNodeList(node.actions, `${path}/a`, hooks, opsDict, subDurPaths);
      for (let d = 0; d < subDurPaths.length; d++) durationPathsOut.push(subDurPaths[d]);
      const parsedDur = {
        kind: rawDur.kind,
        code: DURATION_KIND[rawDur.kind],
        n: rawDur.n,
        rearm: rawDur.rearm,
        refresh: rawDur.refresh,
        renewable: rawDur.kind === 'thisTurn' || rawDur.kind === 'nextTurn',
      };
      out[i] = {
        node,
        path,
        kind: KIND_DURATION,
        hook,
        op: null,
        duration: parsedDur,
        thenNodes: null,
        elseNodes: null,
        actionNodes,
        durationPaths: subDurPaths,
      };
      continue;
    }

    if (Array.isArray(node.if)) {
      const subDurPaths = [];
      const thenNodes = compileNodeList(node.then, `${path}/t`, hooks, opsDict, subDurPaths);
      const elseNodes = compileNodeList(node.else, `${path}/e`, hooks, opsDict, subDurPaths);
      for (let d = 0; d < subDurPaths.length; d++) durationPathsOut.push(subDurPaths[d]);
      out[i] = {
        node,
        path,
        kind: KIND_COND,
        hook,
        op: null,
        duration: null,
        thenNodes,
        elseNodes,
        actionNodes: null,
        durationPaths: subDurPaths.length > 0 ? subDurPaths : null,
      };
      continue;
    }

    if (node.effectId != null) {
      out[i] = {
        node,
        path,
        kind: KIND_EFFECT,
        hook,
        op: null,
        duration: null,
        thenNodes: null,
        elseNodes: null,
        actionNodes: null,
        durationPaths: null,
      };
      continue;
    }

    out[i] = {
      node,
      path,
      kind: KIND_PRIM,
      hook,
      op: node.op ?? null,
      duration: null,
      thenNodes: null,
      elseNodes: null,
      actionNodes: null,
      durationPaths: null,
    };
  }
  return out;
}

function getCompiledTraits(traits) {
  if (traits === _lastCompiledTraits0) return _lastCompiled0;
  if (traits === _lastCompiledTraits1) return _lastCompiled1;
  let compiled = _compiledTraitsCache.get(traits);
  if (compiled === undefined) {
    if (!Object.isFrozen(traits)) return null;
    const hooks = new Set();
    const opsDict = Object.create(null);
    const allDurPaths = [];
    const roots = compileNodeList(traits, '', hooks, opsDict, allDurPaths) ?? [];

    let hasHooklessEmitRoot = false;
    for (let i = 0; i < roots.length; i++) {
      const r = roots[i];
      if (!r) continue;
      if (!r.hook && !PURE_NOOP_EMIT_OPS.has(r.op)) {
        hasHooklessEmitRoot = true;
      }
    }

    // Pre-compile per-hook root dispatch lists so emit(hook, ctx, traits) only touches
    // roots that can actually execute on `hook` (matching hook, hookless root, or root with durations).
    const byHook = Object.create(null);
    const buildListForHook = (h) => {
      const list = [];
      for (let i = 0; i < roots.length; i++) {
        const r = roots[i];
        if (!r) continue;
        if (r.hook === null || r.hook === h || r.durationPaths !== null) {
          list.push(r);
        }
      }
      return list.length > 0 ? list : null;
    };
    if (hasHooklessEmitRoot) {
      for (let i = 0; i < HOOKS.length; i++) {
        byHook[HOOKS[i]] = buildListForHook(HOOKS[i]);
      }
    }
    for (const h of hooks) {
      if (byHook[h] === undefined) byHook[h] = buildListForHook(h);
    }

    compiled = {
      roots,
      hooks,
      opsDict,
      byHook,
      buildListForHook,
      hasHooklessEmitRoot,
      hasSpeed: hooks.has('speed') || opsDict.speedStage === true,
      hasImmuneStatus: opsDict.immuneStatus === true,
      hasImmuneFoeCrit: opsDict.immuneFoeCrit === true,
      hasMustCrit: opsDict.mustCrit === true,
      hasHealMul: opsDict.healMul === true,
      hasChenxi: opsDict.chenxiTurnStart === true,
    };
    _compiledTraitsCache.set(traits, compiled);
  }
  _lastCompiledTraits1 = _lastCompiledTraits0;
  _lastCompiled1 = _lastCompiled0;
  _lastCompiledTraits0 = traits;
  _lastCompiled0 = compiled;
  return compiled;
}

/**
 * O(1) check whether `emit(hook, ctx, traits)` can possibly run any node on `traits`.
 * Allows hot call sites (e.g. `priority-pipeline.mjs`, `traitHitModifiers`) to skip
 * allocating `effectContext` when a fighter's traits have no handler for `hook`.
 * @param {Array | null | undefined} traits
 * @param {string} hook
 * @returns {boolean}
 */
export function canEmitTraitHook(traits, hook) {
  if (!traits || !traits.length) return false;
  const compiled = getCompiledTraits(traits);
  if (!compiled) return true;
  if (!compiled.hasHooklessEmitRoot && !compiled.hooks.has(hook)) return false;
  let list = compiled.byHook[hook];
  if (list === undefined) {
    list = compiled.buildListForHook(hook);
    compiled.byHook[hook] = list;
  }
  return list !== null;
}

const _mergedTraitsCache = new WeakMap();
function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const key in value) {
      if (traitHasOwn.call(value, key)) deepFreeze(value[key]);
    }
    Object.freeze(value);
  }
  return value;
}

/**
 * Merge two frozen trait arrays (e.g. `soul.rules` + `equipped.rules`) with a 2-level WeakMap cache,
 * avoiding repeated `validateTraits` + `structuredClone` overhead in `createBattle`.
 * @param {readonly Object[] | null | undefined} baseTraits
 * @param {readonly Object[] | null | undefined} extraTraits
 * @returns {readonly Object[] | null}
 */
export function mergeFrozenTraits(baseTraits, extraTraits) {
  const hasBase = Array.isArray(baseTraits) && baseTraits.length > 0;
  const hasExtra = Array.isArray(extraTraits) && extraTraits.length > 0;
  if (!hasBase && !hasExtra) return null;
  if (!hasExtra) return baseTraits;
  if (!hasBase) return extraTraits;
  if (Object.isFrozen(baseTraits) && Object.isFrozen(extraTraits)) {
    let inner = _mergedTraitsCache.get(baseTraits);
    if (inner) {
      const hit = inner.get(extraTraits);
      if (hit) return hit;
    } else {
      inner = new WeakMap();
      _mergedTraitsCache.set(baseTraits, inner);
    }
    const merged = Object.freeze([...baseTraits, ...extraTraits]);
    inner.set(extraTraits, merged);
    return merged;
  }
  const merged = [...baseTraits, ...extraTraits];
  validateTraits(merged);
  return deepFreeze(structuredClone(merged));
}

function hasAnyActivePath(traitState, paths) {
  if (!traitState || !paths) return false;
  if (paths.length === 1) return Boolean(traitState[paths[0]]?.a);
  for (let i = 0; i < paths.length; i++) {
    if (traitState[paths[i]]?.a) return true;
  }
  return false;
}

function runCompiledList(nodes, ctx) {
  const len = nodes.length;
  if (len === 0) return false;
  const saved = ctx.lastTriggered;
  let previous = null;
  let any = false;
  const hook = ctx.hook;
  for (let i = 0; i < len; i++) {
    const cnode = nodes[i];
    if (!cnode) continue;
    if (cnode.hook !== null && cnode.hook !== hook && !hasAnyActivePath(ctx.self.traitState, cnode.durationPaths)) continue;
    ctx.lastTriggered = previous;
    const triggered = visitCompiled(cnode, ctx);
    previous = triggered;
    if (triggered) any = true;
  }
  ctx.lastTriggered = saved;
  return any;
}

function walkCompiledForHook(nodes, ctx) {
  const len = nodes.length;
  if (len === 0) return false;
  const saved = ctx.lastTriggered;
  let previous = null;
  let any = false;
  const hook = ctx.hook;
  for (let i = 0; i < len; i++) {
    const cnode = nodes[i];
    if (!cnode) continue;
    if (cnode.hook !== hook && !hasAnyActivePath(ctx.self.traitState, cnode.durationPaths)) continue;
    ctx.lastTriggered = previous;
    const triggered = visitCompiled(cnode, ctx);
    previous = triggered;
    if (triggered) any = true;
  }
  ctx.lastTriggered = saved;
  return any;
}

function descendActiveCompiled(nodes, ctx) {
  const len = nodes.length;
  if (len === 0) return false;
  const saved = ctx.lastTriggered;
  const savedDescending = ctx.descending;
  ctx.descending = true;
  let previous = null;
  let any = false;
  try {
    for (let i = 0; i < len; i++) {
      const cnode = nodes[i];
      if (!cnode || !hasAnyActivePath(ctx.self.traitState, cnode.durationPaths)) continue;
      ctx.lastTriggered = previous;
      const triggered = visitCompiled(cnode, ctx);
      previous = triggered;
      if (triggered) any = true;
    }
  } finally {
    ctx.descending = savedDescending;
  }
  ctx.lastTriggered = saved;
  return any;
}

function runSkillEffectNode(node, ctx) {
  if (ctx.approx) return false;
  const sFx = ctx.self?.effects;
  const tFx = ctx.target?.effects;
  const hadAny = (sFx && sFx.length > 0) || (tFx && tFx.length > 0);
  let before = null;
  if (hadAny) {
    before = new Set();
    if (sFx) for (let i = 0; i < sFx.length; i++) before.add(sFx[i]);
    if (tFx) for (let i = 0; i < tFx.length; i++) before.add(tFx[i]);
  }
  const ok = invokeSkillEffect(node.effectId, node.args ?? [], ctx).succeeded;
  const sAfter = ctx.self?.effects;
  if (sAfter) {
    for (let i = 0; i < sAfter.length; i++) {
      if (!before || !before.has(sAfter[i])) sAfter[i].origin = 'trait';
    }
  }
  const tAfter = ctx.target?.effects;
  if (tAfter) {
    for (let i = 0; i < tAfter.length; i++) {
      if (!before || !before.has(tAfter[i])) tAfter[i].origin = 'trait';
    }
  }
  return ok;
}

function visitCompiled(cnode, ctx) {
  const hookOk = cnode.hook === null || cnode.hook === ctx.hook;
  const kind = cnode.kind;
  if (kind === KIND_PRIM) {
    if (!hookOk) return false;
    const fn = PRIMITIVES[cnode.op];
    if (!fn) throw Error(`未知特性原语 ${cnode.op}`);
    return fn(cnode.node, ctx);
  }
  if (kind === KIND_COND) {
    if (!hookOk) {
      if (!hasAnyActivePath(ctx.self.traitState, cnode.durationPaths)) return false;
      const thenRan = cnode.thenNodes ? descendActiveCompiled(cnode.thenNodes, ctx) : false;
      const elseRan = cnode.elseNodes ? descendActiveCompiled(cnode.elseNodes, ctx) : false;
      return thenRan || elseRan;
    }
    const preds = cnode.node.if;
    for (let i = 0; i < preds.length; i++) {
      if (!testPredicate(preds[i], ctx)) {
        return cnode.elseNodes ? runCompiledList(cnode.elseNodes, ctx) : false;
      }
    }
    return cnode.thenNodes ? runCompiledList(cnode.thenNodes, ctx) : false;
  }
  if (kind === KIND_DURATION) {
    const duration = cnode.duration;
    const path = cnode.path;
    const armOk = cnode.hook !== null ? hookOk : !ctx.descending;
    if (ctx.approx && !ctx.armDurations) {
      const record = ctx.self.traitState?.[path];
      const pendingNext = record?.p === 1 && (record?.k === 'next' || record?.k === 'nexts');
      if (record?.a !== 1 && !pendingNext) return false;
      return cnode.actionNodes ? runCompiledList(cnode.actionNodes, ctx) : false;
    }
    let record = ctx.self.traitState?.[path];
    const inactive = !record || (record.a !== 1 && record.p !== 1);
    if (armOk && (!record || duration.refresh || (inactive && (duration.renewable || duration.rearm)))) {
      record = startDurationParsed(duration, ctx, path);
    }
    if (record?.a !== 1) return false;
    const ran = cnode.actionNodes
      ? (armOk ? runCompiledList(cnode.actionNodes, ctx) : walkCompiledForHook(cnode.actionNodes, ctx))
      : false;
    if (duration.kind === 'nTimes' && ran && (!ctx.approx || ctx.commitCharges)) {
      record.l -= 1;
      if (record.l <= 0) record.a = 0;
    }
    return ran;
  }
  // KIND_EFFECT
  if (!hookOk) return false;
  return runSkillEffectNode(cnode.node, ctx);
}

function hasActiveUnder(fighter, path) {
  const state = fighter.traitState;
  if (!state) return false;
  if (state[path]?.a) return true;
  const prefix = `${path}/`;
  for (const key in state) if (state[key]?.a && key.startsWith(prefix)) return true;
  return false;
}

function runList(nodes, ctx, prefix) {
  if (!nodes?.length) return false;
  const saved = ctx.lastTriggered;
  let previous = null;
  let any = false;
  for (let i = 0; i < nodes.length; i++) {
    if (nodes[i].hook && nodes[i].hook !== ctx.hook && !hasActiveUnder(ctx.self, nodePath(prefix,i))) continue;
    ctx.lastTriggered = previous;
    const triggered = visit(nodes[i], ctx, nodePath(prefix, i));
    previous = triggered;
    any = any || triggered;
  }
  ctx.lastTriggered = saved;
  return any;
}

function walkForHook(nodes, ctx, prefix) {
  if (!nodes?.length) return false;
  const saved = ctx.lastTriggered;
  let previous = null;
  let any = false;
  for (let i = 0; i < nodes.length; i++) {
    const path = nodePath(prefix, i);
    const node = nodes[i];
    if (node.hook !== ctx.hook && !hasActiveUnder(ctx.self, path)) continue;
    ctx.lastTriggered = previous;
    const triggered = visit(node, ctx, path);
    previous = triggered;
    any = any || triggered;
  }
  ctx.lastTriggered = saved;
  return any;
}

function descendActive(nodes, ctx, prefix) {
  if (!nodes?.length) return false;
  const saved = ctx.lastTriggered;
  const savedDescending = ctx.descending;
  ctx.descending = true;
  let previous = null;
  let any = false;
  try {
    for (let i = 0; i < nodes.length; i++) {
      const path = nodePath(prefix, i);
      if (!hasActiveUnder(ctx.self, path)) continue;
      ctx.lastTriggered = previous;
      const triggered = visit(nodes[i], ctx, path);
      previous = triggered;
      any = any || triggered;
    }
  } finally {
    ctx.descending = savedDescending;
  }
  ctx.lastTriggered = saved;
  return any;
}

function visit(node, ctx, path) {
  const hookOk = !node.hook || node.hook === ctx.hook;
  const duration = durationOf(node);
  if (duration) {
    // A hookless duration sits under a timed wrapper (e.g. 先出手时). Visited while descending from another hook it
    // must not arm or extend: only its own emission (the wrapper's hook) may do that.
    const armOk = node.hook ? hookOk : !ctx.descending;
    if (ctx.approx && !ctx.armDurations) {
      const record = ctx.self.traitState?.[path];
      const pendingNext = record?.p === 1 && (record?.k === 'next' || record?.k === 'nexts');
      if (record?.a !== 1 && !pendingNext) return false;
      return runList(node.actions, ctx, `${path}/a`);
    }
    let record = ctx.self.traitState?.[path];
    const renewable = duration.kind === 'thisTurn' || duration.kind === 'nextTurn';
    const inactive = !record || (record.a !== 1 && record.p !== 1);
    if (armOk && (!record || duration.refresh || (inactive && (renewable || duration.rearm)))) record = startDuration(node, ctx, path);
    if (record?.a !== 1) return false;
    const ran = armOk ? runList(node.actions, ctx, `${path}/a`) : walkForHook(node.actions, ctx, `${path}/a`);
    if (duration.kind === 'nTimes' && ran && (!ctx.approx || ctx.commitCharges)) {
      record.l -= 1;
      if (record.l <= 0) record.a = 0;
    }
    return ran;
  }
  if (isConditional(node)) {
      if (!hookOk) {
        if (!hasActiveUnder(ctx.self, path)) return false;
        const thenRan = descendActive(node.then, ctx, `${path}/t`);
        const elseRan = descendActive(node.else, ctx, `${path}/e`);
        return thenRan || elseRan;
      }
    const ok = node.if.every(pred => testPredicate(pred, ctx));
    return runList(ok ? node.then : node.else, ctx, `${path}/${ok ? 't' : 'e'}`);
  }
  if (!hookOk) return false;
  if (node.effectId != null) {
    return runSkillEffectNode(node, ctx);
  }
  const fn = PRIMITIVES[node.op];
  if (!fn) throw Error(`未知特性原语 ${node.op}`);
  return fn(node, ctx);
}

export function emit(hook, ctx, traits) {
  if (!traits?.length) return ctx;
  const compiled = getCompiledTraits(traits);
  if (compiled !== null) {
    if (!compiled.hasHooklessEmitRoot && !compiled.hooks.has(hook)) return ctx;
    let list = compiled.byHook[hook];
    if (list === undefined) {
      list = compiled.buildListForHook(hook);
      compiled.byHook[hook] = list;
    }
    if (list === null) return ctx;
    ctx.hook = hook;
    ctx.lastTriggered = null;
    const wasTrait = ctx.inTrait;
    ctx.inTrait = true;
    try { runCompiledList(list, ctx); } finally { ctx.inTrait = wasTrait; }
    return ctx;
  }
  ctx.hook = hook;
  ctx.lastTriggered = null;
  // Trait-origin healing is not "skill" healing (heal block distinguishes them).
  const wasTrait = ctx.inTrait;
  ctx.inTrait = true;
  try { runList(traits, ctx, ''); } finally { ctx.inTrait = wasTrait; }
  return ctx;
}

export function beginTraitTurn(fighters) {
  for (let i = 0; i < fighters.length; i++) {
    const state = fighters[i]?.traitState;
    if (!state) continue;
    for (const key in state) {
      const record = state[key];
      if (!record || typeof record !== 'object') continue;
      if (record.p && (record.k === 'next' || record.k === 'nexts')) {
        record.p = 0;
        record.a = 1;
      }
    }
  }
}

export function endTraitTurn(fighters, round) {
  for (let i = 0; i < fighters.length; i++) {
    const state = fighters[i]?.traitState;
    if (!state) continue;
    for (const key in state) {
      const record = state[key];
      if (!record || typeof record !== 'object') continue;
      if (!record.a || record.p) continue;
      if (record.e && record.b === round) continue;
      if (record.k === 'this' || record.k === 'turns' || record.k === 'next' || record.k === 'nexts') {
        record.l -= 1;
        if (record.l <= 0) record.a = 0;
      }
    }
  }
  tickTimedShields(fighters, round);
}

const traitHasOwn = Object.prototype.hasOwnProperty;
function fastCloneTraitVal(value) {
  if (value == null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    const len = value.length;
    const out = new Array(len);
    for (let i = 0; i < len; i++) {
      const item = value[i];
      out[i] = (item != null && typeof item === 'object') ? fastCloneTraitVal(item) : item;
    }
    return out;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto === Object.prototype || proto === null) {
    const out = proto === null ? Object.create(null) : {};
    for (const k in value) {
      if (!traitHasOwn.call(value, k)) continue;
      const v = value[k];
      out[k] = (v != null && typeof v === 'object') ? fastCloneTraitVal(v) : v;
    }
    return out;
  }
  if (value instanceof Set) return new Set(value);
  if (value instanceof Map) {
    const out = new Map();
    for (const [k, v] of value) out.set(k, (v != null && typeof v === 'object') ? fastCloneTraitVal(v) : v);
    return out;
  }
  return Object.isFrozen(value) ? value : structuredClone(value);
}

export function cloneTraitState(state) {
  if (!state) return state;
  const copy = {};
  for (const key in state) {
    if (!traitHasOwn.call(state, key)) continue;
    const record = state[key];
    if (!record || typeof record !== 'object') {
      copy[key] = record;
      continue;
    }
    if (Array.isArray(record) || record.k === undefined) {
      copy[key] = fastCloneTraitVal(record);
      continue;
    }
    const cloned = {k: record.k, a: record.a, p: record.p, l: record.l, b: record.b, e: record.e};
    for (const field in record) {
      if (field === 'k' || field === 'a' || field === 'p' || field === 'l' || field === 'b' || field === 'e') continue;
      if (!traitHasOwn.call(record, field)) continue;
      const value = record[field];
      cloned[field] = (value != null && typeof value === 'object') ? fastCloneTraitVal(value) : value;
    }
    copy[key] = cloned;
  }
  return copy;
}

/**
 * Walks the fighter's passive traits. `visitNode(node, {times})` gets each passive node; `times` is the path of the
 * enclosing 次数类 (nTimes) window, if any. `turn` supplies the foe's move and the holder's own order for predicates.
 * `descend` (immunity queries only) also reaches own-hook windows that are running inside a conditional, whatever the
 * conditional's predicate says now: a window started at the first move keeps its immunity afterwards.
 */
function scan(fighter, foe, battle, visitNode, turn = null, {descend = false} = {}) {
  if (!fighter?.traits?.length) return null;
  const ctx = {
    self: fighter,
    foe,
    state: battle,
    boss: battle?.boss ?? 0,
    round: battle?.round ?? 0,
    lastTriggered: null,
    movedFirst: turn && 'movedFirst' in turn ? turn.movedFirst : false,
    hasFirstPriority: turn && 'hasFirstPriority' in turn ? turn.hasFirstPriority : (turn?.movedFirst === true),
    move: turn?.move ?? null,
  };
  let found = null;
  const compiled = getCompiledTraits(fighter.traits);
  if (compiled !== null) {
    const walkRunningC = (nodes, times) => {
      if (!nodes) return;
      for (let i = 0; i < nodes.length; i++) {
        const cnode = nodes[i];
        if (!cnode || !cnode.durationPaths) continue;
        if (cnode.kind === KIND_DURATION) {
          if (cnode.hook && fighter.traitState?.[cnode.path]?.a === 1) {
            walkC(cnode.actionNodes, cnode.duration.kind === 'nTimes' ? cnode.path : times);
          }
          continue;
        }
        if (cnode.kind === KIND_COND) {
          walkRunningC(cnode.thenNodes, times);
          walkRunningC(cnode.elseNodes, times);
        }
      }
    };
    const walkC = (nodes, times) => {
      if (!nodes) return;
      for (let i = 0; i < nodes.length; i++) {
        const cnode = nodes[i];
        if (!cnode) continue;
        if (cnode.kind === KIND_DURATION) {
          if (fighter.traitState?.[cnode.path]?.a !== 1) continue;
          walkC(cnode.actionNodes, cnode.duration.kind === 'nTimes' ? cnode.path : times);
          continue;
        }
        if (cnode.hook) {
          if (descend && cnode.kind === KIND_COND && cnode.durationPaths) {
            walkRunningC(cnode.thenNodes, times);
            walkRunningC(cnode.elseNodes, times);
          }
          continue;
        }
        if (cnode.kind === KIND_COND) {
          const preds = cnode.node.if;
          let ok = true;
          for (let p = 0; p < preds.length; p++) {
            if (!testPredicate(preds[p], ctx)) { ok = false; break; }
          }
          walkC(ok ? cnode.thenNodes : cnode.elseNodes, times);
          if (descend && cnode.durationPaths) walkRunningC(ok ? cnode.elseNodes : cnode.thenNodes, times);
          continue;
        }
        const value = visitNode(cnode.node, {times});
        if (value != null) found = value;
      }
    };
    walkC(compiled.roots, null);
    return found;
  }
  const walkRunning = (nodes, prefix, times) => {
    if (!nodes) return;
    for (let i = 0; i < nodes.length; i++) {
      const path = nodePath(prefix, i);
      const node = nodes[i];
      const duration = durationOf(node);
      if (duration) {
        if (node.hook && fighter.traitState?.[path]?.a === 1) walk(node.actions, `${path}/a`, duration.kind === 'nTimes' ? path : times);
        continue;
      }
      if (isConditional(node)) {
        walkRunning(node.then, `${path}/t`, times);
        walkRunning(node.else, `${path}/e`, times);
      }
    }
  };
  const walk = (nodes, prefix, times) => {
    if (!nodes) return;
    for (let i = 0; i < nodes.length; i++) {
      const path = nodePath(prefix, i);
      const node = nodes[i];
      const duration = durationOf(node);
      if (duration) {
        if (fighter.traitState?.[path]?.a !== 1) continue;
        walk(node.actions, `${path}/a`, duration.kind === 'nTimes' ? path : times);
        continue;
      }
      // Hooked actions are not permanent passives. An active duration may contain
      // unhooked passive nodes, but a future timed condition is not active yet.
      if (node.hook) {
        if (descend && isConditional(node)) {
          walkRunning(node.then, `${path}/t`, times);
          walkRunning(node.else, `${path}/e`, times);
        }
        continue;
      }
      if (isConditional(node)) {
        const ok = node.if.every(pred => testPredicate(pred, ctx));
        walk(ok ? node.then : node.else, `${path}/${ok ? 't' : 'e'}`, times);
        if (descend) walkRunning(ok ? node.else : node.then, `${path}/${ok ? 'e' : 't'}`, times);
        continue;
      }
      const value = visitNode(node, {times});
      if (value != null) found = value;
    }
  };
  walk(fighter.traits, '', null);
  return found;
}

function immunityApplies(node, kind, id) {
  if (node.op !== 'immuneStatus') return false;
  if (node.kind === 'statDown' || node.status === 'statDown') return kind === 'statDown';
  if (kind !== 'status') return false;
  return node.status == null || node.status === id;
}

// One charge of a 次数类 window is spent when it blocks; the window ends when no charge is left.
function spendCharge(fighter, path) {
  const record = fighter.traitState?.[path];
  if (!record) return;
  record.l -= 1;
  if (record.l <= 0) record.a = 0;
}

/**
 * Immunity to a status (kind 'status', with id) or to stat drops (kind 'statDown'), from the holder's own traits.
 * A probabilistic node (chancePercent) is rolled with `random` only when the caller passes it; a deterministic-only
 * caller never draws. A blocking 次数类 window spends one charge. `turn`: {move: the foe's move, movedFirst: holder's order}.
 */
export function traitBlocks(fighter, foe, battle, kind, id, random = null, turn = null, {bossOnly = false, activeToxic = false} = {}) {
  if (!bossOnly) {
    const isStatus = kind === 'status';
    const isStatDown = kind === 'statDown';
    let query = null;
    if (isStatus && hasBattleRule(battle, RULE_CHANNELS.BLOCKS_STATUS_GLOBAL)) {
      query = {fighter, foe, battle, state: battle, kind, id, random, activeToxic};
      if (queryRuleAny(RULE_CHANNELS.BLOCKS_STATUS_GLOBAL, query)) return true;
    } else if (isStatDown && hasBattleRule(battle, RULE_CHANNELS.BLOCKS_STAT_DOWN_GLOBAL)) {
      query = {fighter, foe, battle, state: battle, kind, id, random, activeToxic};
      if (queryRuleAny(RULE_CHANNELS.BLOCKS_STAT_DOWN_GLOBAL, query)) return true;
    }
    if (!fighter?.traits?.length) return false;
    if (isStatus && hasBattleRule(battle, RULE_CHANNELS.BLOCKS_STATUS)) {
      if (!query) query = {fighter, foe, battle, state: battle, kind, id, random, activeToxic};
      if (queryRuleAny(RULE_CHANNELS.BLOCKS_STATUS, query)) return true;
    } else if (isStatDown && hasBattleRule(battle, RULE_CHANNELS.BLOCKS_STAT_DOWN)) {
      if (!query) query = {fighter, foe, battle, state: battle, kind, id, random, activeToxic};
      if (queryRuleAny(RULE_CHANNELS.BLOCKS_STAT_DOWN, query)) return true;
    }
  } else if (!fighter?.traits?.length) {
    return false;
  }
  const compiled = getCompiledTraits(fighter.traits);
  if (compiled && !compiled.hasImmuneStatus) return false;
  let done = false;
  return scan(fighter, foe, battle, (node, info) => {
    if (done || !immunityApplies(node, kind, id)) return null;
    // bossOnly: only boss-tier (高级) immunity counts (used when a bypass note is in force).
    if (bossOnly && node.tier !== 'boss') return null;
    if (node.chancePercent != null && node.chancePercent < 100) {
      if (!random || random() * 100 >= node.chancePercent) return null;
    }
    if (info.times) spendCharge(fighter, info.times);
    done = true;
    return true;
  }, turn, {descend: true}) === true;
}

/**
 * Crit immunity from the defender's traits (immuneFoeCrit). Called only for a crit that would deal damage; each
 * call rolls its own chance (one roll per node, stopping at the first success). Returns the node or null.
 */
export function traitCritImmunity(fighter, foe, battle, random, turn = null) {
  if (!fighter?.traits?.length) return null;
  const compiled = getCompiledTraits(fighter.traits);
  if (compiled && !compiled.hasImmuneFoeCrit) return null;
  let hit = null;
  scan(fighter, foe, battle, node => {
    if (hit || node.op !== 'immuneFoeCrit') return null;
    const chance = node.chancePercent ?? 100;
    if (chance < 100 && random() * 100 >= chance) return null;
    hit = node;
    return true;
  }, turn, {descend: true});
  return hit;
}

export function traitMustCrit(fighter, foe, battle) {
  if (!fighter?.traits?.length) return null;
  const compiled = getCompiledTraits(fighter.traits);
  if (compiled && !compiled.hasMustCrit) return null;
  let best = null;
  scan(fighter, foe, battle, node => {
    if (node.op !== 'mustCrit') return null;
    best = best == null ? node.chancePercent : Math.max(best, node.chancePercent);
    return null;
  });
  return best;
}

/** True when an active (unconditional or satisfied) passive node with this op exists, e.g. 'ignoreFoeUp'. */
export function traitHasPassive(fighter, foe, battle, op) {
  if (!fighter?.traits?.length) return false;
  const compiled = getCompiledTraits(fighter.traits);
  if (compiled && compiled.opsDict[op] !== true) return false;
  return scan(fighter, foe, battle, node => (node.op === op ? true : null)) === true;
}

/** True when `holder` currently blocks `victim` from raising stat stages (active `blockFoeStatUp`). */
export function traitBlocksFoeStatUp(holder, victim, battle) {
  return traitHasPassive(holder, victim, battle, 'blockFoeStatUp');
}

/** Product of active `healMul` passive multipliers on `fighter` (read before healing). */
export function traitHealMultiplier(fighter, foe, battle) {
  if (!fighter?.traits?.length) return 1;
  const compiled = getCompiledTraits(fighter.traits);
  if (compiled && !compiled.hasHealMul) return 1;
  let mul = 1;
  scan(fighter, foe, battle, node => {
    if (node.op === 'healMul') mul *= 1 + node.pct / 100;
    return null;
  });
  return mul;
}

export function traitApprox(fighter, foe, hook, battle, extra = {}) {
  const basePower = extra.power ?? extra.move?.Power ?? 0;
  if (!canEmitTraitHook(fighter?.traits, hook)) {
    return {outgoingMul: 1, incomingMul: 1, priorityAdd: 0, heal: 0, bonusDamage: 0, power: basePower, foePowerMul: 1, mustHit: false, dodgePct: 0, hitDelta: 0, defIgnorePct: 0};
  }
  const ctx = {
    self: fighter,
    foe,
    state: battle,
    boss: battle?.boss ?? 0,
    // nextRound: the approximation is for the round about to be played (battle.round is the last finished one).
    round: (battle?.round ?? extra.round ?? 0) + (extra.nextRound ? 1 : 0),
    dealt: extra.dealt ?? 0,
    strikeDamage: extra.strikeDamage ?? 0,
    move: extra.move ?? null,
    power: basePower,
    movedFirst: 'movedFirst' in extra ? extra.movedFirst : false,
    outgoingMul: 1,
    incomingMul: 1,
    priorityAdd: 0,
    healTotal: 0,
    bonusDamage: 0,
    foePowerMul: 1,
    approx: true,
    armDurations: extra.armDurations === true,
    commitCharges: extra.commitCharges === true,
    commitCounters: extra.commitCounters === true, // batch 29 round 2: counter steps written on a prediction clone
    targetHpAfter: extra.targetHpAfter ?? null,
    // Batch 29 r2: the foe's HP before the strike and the expected strike damage (threshold riders on afterAttack).
    targetHpBefore: extra.targetHpBefore ?? null,
    attackDealt: extra.attackDealt ?? 0,
    lastTriggered: null,
    mustHit: false,
    dodgePct: 0,
    hitDelta: 0,
  };
  emit(hook, ctx, fighter.traits);
  return {outgoingMul: ctx.outgoingMul, incomingMul: ctx.incomingMul, priorityAdd: ctx.priorityAdd, heal: ctx.healTotal, bonusDamage: ctx.bonusDamage, power: ctx.power, foePowerMul: ctx.foePowerMul, mustHit: ctx.mustHit === true, dodgePct: ctx.dodgePct, hitDelta: ctx.hitDelta, defIgnorePct: ctx.defIgnorePct ?? 0};
}

/**
 * Batch 29: soul-held hit modifiers for one attack, read before the engine's hit roll.
 * `ctxFor(holder, other)` builds the hook context (the engine's effectContext); no RNG is drawn here.
 * attacker 'hitCheck': mustHit. defender 'defendHit': dodgePct (added to the avoidance chance), hitDelta (signed points added to the attacker's hit chance; negative lowers it).
 */
export function traitHitModifiers(attacker, defender, ctxFor) {
  const out = {mustHit: false, dodgePct: 0, hitDelta: 0};
  if (canEmitTraitHook(attacker?.traits, 'hitCheck')) {
    const ctx = ctxFor(attacker, defender);
    ctx.mustHit = false;
    emit('hitCheck', ctx, attacker.traits);
    out.mustHit = ctx.mustHit === true;
  }
  if (canEmitTraitHook(defender?.traits, 'defendHit')) {
    const ctx = ctxFor(defender, attacker);
    ctx.dodgePct = 0;
    ctx.hitDelta = 0;
    emit('defendHit', ctx, defender.traits);
    out.dodgePct = ctx.dodgePct;
    out.hitDelta = ctx.hitDelta;
  }
  return out;
}

/**
 * Batch 29 round 2: the speed-stage change soul-held for the coming round (speed hook, 先出手时下回合速度+N).
 * Pending windows armed last round are treated as active, so the result is the same before and after beginTraitTurn.
 * Pure: works on a probe copy, never on the live fighter.
 */
export function traitSpeedBonus(fighter, foe, battle) {
  if (!fighter?.traits?.length) return 0;
  const compiled = getCompiledTraits(fighter.traits);
  if (compiled && !compiled.hasSpeed) return 0;
  const probe = {...fighter, traitState: cloneTraitState(fighter.traitState) ?? {}};
  beginTraitTurn([probe]);
  const ctx = {
    self: probe, foe, state: battle, boss: battle?.boss ?? 0, round: battle?.round ?? 0,
    lastTriggered: null, movedFirst: false, approx: false, speedStage: 0,
    outgoingMul: 1, incomingMul: 1, priorityAdd: 0, healTotal: 0, dealt: 0, strikeDamage: 0, move: null, power: 0,
  };
  emit('speed', ctx, probe.traits);
  return ctx.speedStage;
}

/**
 * Flat speed points ignored on the opponent by `foe`'s active traits for the acting-order check
 * (e.g. 晨曦之星战甲 SuitID=447: ignores 10 foe speed during this round if unstatused at turnStart, PvP only).
 */
export function traitIgnoredFoeSpeed(foe, battle) {
  if (!foe || foe.hp <= 0 || (battle?.boss ?? 0) !== 0) return 0;
  const round = battle?.round ?? 0;
  const rec = foe.traitState?.['chenxi:ignoreFoeSpd'];
  if (rec && rec.a === 1 && rec.b === round && round > 0) return rec.n ?? 0;
  if (!foe.traits?.length) return 0;
  const compiled = getCompiledTraits(foe.traits);
  if (compiled) return (compiled.hasChenxi && (foe.statuses?.length ?? 0) === 0) ? 10 : 0;
  if (foe.traits.some(n => n.op === 'chenxiTurnStart') && (foe.statuses?.length ?? 0) === 0) return 10;
  return 0;
}
