/**
 * Single-File Autonomous Spirit Plugin Kernel (`simulator/kernel/spirit-plugin.mjs`).
 *
 * Lets a spirit live in ONE cohesive file (`simulator/spirits/<id>-<slug>.mjs`) without
 * editing `engine.mjs`, `traits/primitives.mjs`, `souls/compile.mjs`, or `effects/conditional.mjs`.
 *
 * At startup, `registerSpiritPlugin(plugin)` compiles the declarative descriptor straight into
 * the flat runtime registries (`RuleCenter`, `EventCenter`, `SpecOpRegistry`, `SoulCompilerRegistry`,
 * `PRIMITIVES`, `SKILL_EFFECTS`, and scoped state lifecycle sets), keeping battle hot-path overhead at zero.
 */
import { RULE_CHANNELS, registerRule, unregisterRule } from './rule-center.mjs';
import { BATTLE_EVENTS, registerEventWatcher, unregisterEventWatcher } from './event-center.mjs';
import { SPEC_OP_PHASES, registerSpecOp, unregisterSpecOp } from './spec-op-registry.mjs';
import { registerSoulCompiler, unregisterSoulCompiler } from '../souls/compiler-registry.mjs';
import {
  registerStayStateKeys,
  registerStayStatePrefixes,
  registerTurnStateKeys,
  registerSkillStateKeys,
  registerOnLeaveHandler,
  unregisterOnLeaveHandler,
} from '../traits/spirit-helpers.mjs';
import { PRIMITIVES } from '../traits/primitives.mjs';
import { HOOKS } from '../traits/index.mjs';
import { registerSkillEffect, unregisterSkillEffect } from '../effects/registry.mjs';

const VALID_RULE_CHANNELS = new Set(Object.values(RULE_CHANNELS));
const VALID_BATTLE_EVENTS = new Set(Object.values(BATTLE_EVENTS));
const APPROX_ENABLED_HOOKS = new Set(['priority', 'speed', 'modifyOutgoing', 'modifyIncoming']);
const EMPTY_META = Object.freeze({});

/** @type {Map<number, { plugin: Object, teardown: Array<() => void> }>} */
const PLUGINS = new Map();

function resolveRuleChannel(key) {
  if (VALID_RULE_CHANNELS.has(key)) return key;
  if (key in RULE_CHANNELS) return RULE_CHANNELS[key];
  throw Error(`Spirit plugin unknown RuleCenter channel '${key}'`);
}

function resolveBattleEvent(key) {
  if (VALID_BATTLE_EVENTS.has(key)) return key;
  if (key in BATTLE_EVENTS) return BATTLE_EVENTS[key];
  throw Error(`Spirit plugin unknown EventCenter event '${key}'`);
}

function resolveHookName(hook) {
  if (!HOOKS.includes(hook)) {
    throw Error(`Spirit plugin unknown timing hook '${hook}'`);
  }
  return hook;
}

/**
 * Validate and normalize a single-file spirit plugin descriptor.
 * Does NOT mutate global registries until `registerSpiritPlugin(plugin)` is called.
 *
 * @param {Object} spec
 * @returns {Object}
 */
export function defineSpirit(spec) {
  if (!spec || typeof spec !== 'object') throw Error('defineSpirit requires a descriptor object');
  const id = Number(spec.id);
  if (!Number.isInteger(id) || id <= 0) throw Error(`defineSpirit requires positive integer id, got ${spec.id}`);
  if (typeof spec.name !== 'string' || !spec.name.trim()) {
    throw Error(`defineSpirit(${id}) requires a non-empty name`);
  }
  if (spec.soulMatch != null && typeof spec.soulMatch !== 'function') {
    throw Error(`defineSpirit(${id}).soulMatch must be a function`);
  }
  if (spec.soulTextIncludes != null && typeof spec.soulTextIncludes !== 'string' && !Array.isArray(spec.soulTextIncludes)) {
    throw Error(`defineSpirit(${id}).soulTextIncludes must be a string or string[]`);
  }
  return Object.freeze({
    __spiritPlugin: true,
    id,
    slug: typeof spec.slug === 'string' && spec.slug.trim() ? spec.slug.trim() : `spirit-${id}`,
    name: spec.name.trim(),
    soulId: spec.soulId ?? null,
    coreMoveIds: Array.isArray(spec.coreMoveIds) ? [...spec.coreMoveIds] : [],
    compilerPriority: Number.isFinite(spec.compilerPriority) ? spec.compilerPriority : 200,
    soulMatch: spec.soulMatch ?? null,
    soulTextIncludes: spec.soulTextIncludes ?? null,
    soulRules: Array.isArray(spec.soulRules) ? spec.soulRules : [],
    passives: Array.isArray(spec.passives) ? spec.passives : [],
    families: Array.isArray(spec.families) ? [...spec.families] : [`spirit-${id}`],
    assumptions: Array.isArray(spec.assumptions) ? [...spec.assumptions] : [],
    state: spec.state ?? null,
    rules: spec.rules ?? null,
    timings: spec.timings ?? null,
    primitives: spec.primitives ?? null,
    events: spec.events ?? null,
    sideEffects: spec.sideEffects ?? null,
    specOps: spec.specOps ?? null,
    observe: typeof spec.observe === 'function' ? spec.observe : null,
    previewMoveDamage: typeof spec.previewMoveDamage === 'function' ? spec.previewMoveDamage : null,
    meta: spec.meta && typeof spec.meta === 'object' ? Object.freeze({ ...spec.meta }) : EMPTY_META,
  });
}

function buildSoulMatcher(plugin) {
  if (typeof plugin.soulMatch === 'function') return plugin.soulMatch;
  if (typeof plugin.soulTextIncludes === 'string' && plugin.soulTextIncludes.length > 0) {
    const needle = plugin.soulTextIncludes;
    return (text) => typeof text === 'string' && text.includes(needle);
  }
  if (Array.isArray(plugin.soulTextIncludes) && plugin.soulTextIncludes.length > 0) {
    const needles = plugin.soulTextIncludes.filter(s => typeof s === 'string' && s.length > 0);
    if (needles.length > 0) {
      return (text) => typeof text === 'string' && needles.every(n => text.includes(n));
    }
  }
  return null;
}

/**
 * Register a spirit plugin into all engine kernel registries atomically.
 *
 * @param {Object} pluginOrSpec Output of `defineSpirit(...)` or a raw descriptor object
 * @param {{replace?: boolean}} [opts]
 * @returns {Object} Registered normalized plugin descriptor
 */
export function registerSpiritPlugin(pluginOrSpec, { replace = false } = {}) {
  const plugin = pluginOrSpec?.__spiritPlugin ? pluginOrSpec : defineSpirit(pluginOrSpec);
  if (PLUGINS.has(plugin.id)) {
    if (!replace) throw Error(`Spirit plugin ${plugin.id} (${plugin.name}) is already registered`);
    unregisterSpiritPlugin(plugin.id);
  }

  const key = `spirit:${plugin.id}`;
  const teardown = [];

  try {
    // 1. Scoped state lifecycle
    if (plugin.state && typeof plugin.state === 'object') {
      if (plugin.state.stay?.length) registerStayStateKeys(plugin.state.stay);
      if (plugin.state.stayPrefixes?.length) registerStayStatePrefixes(plugin.state.stayPrefixes);
      if (plugin.state.turn?.length) registerTurnStateKeys(plugin.state.turn);
      if (plugin.state.skill?.length) registerSkillStateKeys(plugin.state.skill);
      if (typeof plugin.state.onLeave === 'function') {
        const leaveId = `${key}:onLeave`;
        registerOnLeaveHandler(leaveId, plugin.state.onLeave);
        teardown.push(() => unregisterOnLeaveHandler(leaveId));
      }
    }

    // 2. Cross-spirit RuleCenter rules
    const pluginSideEffectIds = plugin.sideEffects && typeof plugin.sideEffects === 'object'
      ? Object.keys(plugin.sideEffects).map(Number).filter(Number.isFinite)
      : null;
    if (plugin.rules && typeof plugin.rules === 'object') {
      for (const [rawChannel, rawEntry] of Object.entries(plugin.rules)) {
        const channel = resolveRuleChannel(rawChannel);
        const entries = Array.isArray(rawEntry) ? rawEntry : [rawEntry];
        entries.forEach((entry, idx) => {
          const fn = typeof entry === 'function' ? entry : entry?.fn;
          if (typeof fn !== 'function') {
            throw Error(`Spirit plugin ${plugin.id} rule '${rawChannel}' must provide a function`);
          }
          const priority = typeof entry === 'object' && entry !== null && Number.isFinite(entry.priority)
            ? entry.priority
            : 100;
          const ruleId = entries.length === 1 ? `${key}:rule:${channel}` : `${key}:rule:${channel}:${idx}`;
          registerRule(channel, ruleId, fn, {
            priority,
            spiritId: plugin.id,
            soulId: plugin.soulId,
            sideEffectIds: pluginSideEffectIds?.length ? pluginSideEffectIds : null,
          });
          teardown.push(() => unregisterRule(channel, ruleId));
        });
      }
    }

    // 3. Deterministic EventCenter watchers
    if (plugin.events && typeof plugin.events === 'object') {
      for (const [rawEvent, rawEntry] of Object.entries(plugin.events)) {
        const eventType = resolveBattleEvent(rawEvent);
        const entries = Array.isArray(rawEntry) ? rawEntry : [rawEntry];
        entries.forEach((entry, idx) => {
          const fn = typeof entry === 'function' ? entry : entry?.fn;
          if (typeof fn !== 'function') {
            throw Error(`Spirit plugin ${plugin.id} event '${rawEvent}' must provide a function`);
          }
          const priority = typeof entry === 'object' && entry !== null && Number.isFinite(entry.priority)
            ? entry.priority
            : 100;
          const watcherId = entries.length === 1 ? `${key}:ev:${eventType}` : `${key}:ev:${eventType}:${idx}`;
          registerEventWatcher(eventType, watcherId, fn, { priority });
          teardown.push(() => unregisterEventWatcher(eventType, watcherId));
        });
      }
    }

    // 4. Custom named primitives (optional, for plugins also providing AST `soulRules`)
    if (plugin.primitives && typeof plugin.primitives === 'object') {
      for (const [opName, fn] of Object.entries(plugin.primitives)) {
        if (typeof fn !== 'function') throw Error(`Spirit plugin ${plugin.id} primitive '${opName}' must be a function`);
        if (opName in PRIMITIVES && !replace) {
          throw Error(`Spirit plugin ${plugin.id} primitive '${opName}' already exists`);
        }
        const hadPrev = Object.prototype.hasOwnProperty.call(PRIMITIVES, opName);
        const prev = PRIMITIVES[opName];
        PRIMITIVES[opName] = fn;
        teardown.push(() => {
          if (hadPrev) PRIMITIVES[opName] = prev;
          else delete PRIMITIVES[opName];
        });
      }
    }

    // 5. Declarative timing handlers + automatic SoulCompiler registration
    const compiledRules = [...plugin.passives, ...plugin.soulRules];
    if (plugin.timings && typeof plugin.timings === 'object') {
      for (const [hookName, rawHandler] of Object.entries(plugin.timings)) {
        const hook = resolveHookName(hookName);
        const handlers = Array.isArray(rawHandler) ? rawHandler : [rawHandler];
        handlers.forEach((h, idx) => {
          const fn = typeof h === 'function' ? h : h?.fn;
          if (typeof fn !== 'function') {
            throw Error(`Spirit plugin ${plugin.id} timing '${hook}' must be a function`);
          }
          const allowApprox = typeof h === 'object' && h !== null && h.approx != null
            ? Boolean(h.approx)
            : APPROX_ENABLED_HOOKS.has(hook);
          const opName = handlers.length === 1 ? `${key}:${hook}` : `${key}:${hook}:${idx}`;
          PRIMITIVES[opName] = (node, ctx) => {
            if (ctx.approx && !allowApprox) return false;
            return fn(ctx, node);
          };
          teardown.push(() => { delete PRIMITIVES[opName]; });
          compiledRules.push({ hook, op: opName });
        });
      }
    }

    // 6. Skill SideEffects (registered before soul compiler in case soulRules reference effectId)
    if (plugin.sideEffects && typeof plugin.sideEffects === 'object') {
      for (const [rawId, defOrFactory] of Object.entries(plugin.sideEffects)) {
        const effectId = Number(rawId);
        registerSkillEffect(effectId, defOrFactory, { replace });
        teardown.push(() => unregisterSkillEffect(effectId));
      }
    }

    // 7. Skill SpecOps
    if (plugin.specOps && typeof plugin.specOps === 'object') {
      for (const [opName, entry] of Object.entries(plugin.specOps)) {
        const run = typeof entry === 'function' ? entry : entry?.run;
        if (typeof run !== 'function') {
          throw Error(`Spirit plugin ${plugin.id} specOp '${opName}' must provide a run function`);
        }
        const phases = typeof entry === 'object' && entry !== null && entry.phases
          ? entry.phases
          : [SPEC_OP_PHASES.RUN_SPEC];
        registerSpecOp(opName, run, { phases });
        teardown.push(() => unregisterSpecOp(opName));
      }
    }

    // 8. SoulCompiler registration (when soul matcher + at least one rule exist)
    const matcher = buildSoulMatcher(plugin);
    if (matcher && compiledRules.length > 0) {
      const compilerId = `${key}:soul`;
      registerSoulCompiler(
        compilerId,
        (text) => {
          if (!matcher(text)) return null;
          return {
            supported: true,
            rules: compiledRules.map(r => ({ ...r })),
            families: [...plugin.families],
            assumptions: [...plugin.assumptions],
          };
        },
        { priority: plugin.compilerPriority },
      );
      teardown.push(() => unregisterSoulCompiler(compilerId));
    }

    PLUGINS.set(plugin.id, { plugin, teardown });
    return plugin;
  } catch (err) {
    for (let i = teardown.length - 1; i >= 0; i--) {
      try { teardown[i](); } catch { /* rollback best-effort */ }
    }
    throw err;
  }
}

/**
 * Unregister a spirit plugin and cleanly unwind all of its kernel registrations.
 * @param {number} id
 * @returns {boolean}
 */
export function unregisterSpiritPlugin(id) {
  const numId = Number(id);
  const record = PLUGINS.get(numId);
  if (!record) return false;
  PLUGINS.delete(numId);
  for (let i = record.teardown.length - 1; i >= 0; i--) {
    record.teardown[i]();
  }
  return true;
}

/**
 * Return the registered plugin descriptor for `id`, or `null`.
 * @param {number} id
 * @returns {Object | null}
 */
export function getSpiritPlugin(id) {
  return PLUGINS.get(Number(id))?.plugin ?? null;
}

/**
 * Return the frozen declarative `meta` object for plugin `id` (or an empty frozen object `{}`).
 * Allows engine/observed-engine to query spirit traits/flags without hardcoding monster IDs.
 * @param {number} id
 * @returns {Readonly<Record<string, any>>}
 */
export function getSpiritPluginMeta(id) {
  return PLUGINS.get(Number(id))?.plugin?.meta ?? EMPTY_META;
}

/**
 * Populate reusable semantic observation buffer `out` via the spirit plugin's `observe(fighter, ctx, out)` hook.
 * Zero-allocation on the RL/MCTS hot path. Returns `true` if a plugin handler ran.
 *
 * `out` fields (all normalized scalars, reset to 0 before calling the plugin):
 *   - `reviveAvailable`  [0..1]: 1 if a once-per-battle rebirth/endure/sub-takeover is still unused
 *   - `reflectActive`    [0..1]: active hit/death damage reflection intensity (e.g. 1.0 true-dmg, 0.7 percent-dmg)
 *   - `storedCounterDmg` [0..1]: accumulated blocked/taken counter-damage charge ratio
 *   - `s0..s3`          [-1..1]: up to 4 spirit-owned normalized state channels conditioned on `monsterId`
 */
export function observeSpiritPlugin(fighter, ctx, out) {
  out.reviveAvailable = 0;
  out.reflectActive = 0;
  out.storedCounterDmg = 0;
  out.s0 = 0;
  out.s1 = 0;
  out.s2 = 0;
  out.s3 = 0;
  if (!fighter) return false;
  const plugin = PLUGINS.get(Number(fighter.monsterId))?.plugin;
  if (!plugin?.observe) return false;
  plugin.observe(fighter, ctx, out);
  return true;
}

/**
 * Optional simulator-owned move damage preview hook for spirit-specific conditional damage
 * (e.g. stored blocked-damage release or stance-dependent 0-red/pink conversion).
 * Mutates `prevOut` (`{ dmg, afterShield }`) in place and returns `true` if handled.
 */
export function previewSpiritMoveDamage(self, target, moveMeta, ctx, prevOut) {
  if (!self) return false;
  const plugin = PLUGINS.get(Number(self.monsterId))?.plugin;
  if (!plugin?.previewMoveDamage) return false;
  return Boolean(plugin.previewMoveDamage(self, target, moveMeta, ctx, prevOut));
}

/**
 * List all registered single-file spirit plugins in registration order.
 * @returns {Array<{id: number, slug: string, name: string, soulId: string | null}>}
 */
export function listSpiritPlugins() {
  return [...PLUGINS.values()].map(({ plugin }) => ({
    id: plugin.id,
    slug: plugin.slug,
    name: plugin.name,
    soulId: plugin.soulId,
  }));
}
