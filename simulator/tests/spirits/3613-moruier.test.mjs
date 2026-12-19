import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getSpiritPlugin,
  RULE_CHANNELS,
  queryRuleAny,
  queryRuleSum,
  applyRuleDamageCaps,
  runRuleHooks,
  STAY_STATE_KEYS,
  createEmptyStages,
} from '../../kernel/index.mjs';
import { PRIMITIVES } from '../../traits/primitives.mjs';
import { SKILL_EFFECTS, procTurnEndEffects } from '../../effects/registry.mjs';
import { compileSoulText } from '../../souls/compile.mjs';
import {
  MORUIER_3613_ID,
  hasMoruierSoul,
  moruierCores,
  moruierPinkAmpPct,
  moruierBlocksStatus,
  moruierBlocksStatDown,
  moruierDamageCap,
  moruierOnDefeated,
  applyMoruierEntryBlessing,
  tickMoruierBlessingTurnEnd,
  moruier3613,
} from '../../spirits/3613-moruier.mjs';

const mkFighter = (overrides = {}) => ({
  monsterId: MORUIER_3613_ID,
  name: '芳馨·茉蕊儿',
  type: 1,
  hp: 1200,
  maxHp: 1200,
  shield: 0,
  barrier: 0,
  stages: createEmptyStages(),
  statuses: [],
  effects: [],
  traitState: {},
  soul: { mode: 'model', id: 'effectIcon:1825' },
  traits: [{ hook: 'turnStart', op: 'moruierTurnStart' }],
  moves: [
    { id: 37195, name: '王·千春共绽', pp: 5, maxPp: 5, Category: 2 },
    { id: 37194, name: '王·苍生烂漫', pp: 5, maxPp: 5, Category: 2 },
    { id: 37193, name: '琼林落英', pp: 20, maxPp: 20, Category: 2 },
  ],
  ...overrides,
});

const mkFoe = (overrides = {}) => mkFighter({
  monsterId: 3056,
  name: '对手',
  hp: 1000,
  maxHp: 1000,
  soul: { mode: 'off' },
  traits: [],
  moves: [
    { id: 1, name: '技1', pp: 5, maxPp: 5, Category: 1 },
    { id: 2, name: '技2', pp: 5, maxPp: 5, Category: 4 },
  ],
  ...overrides,
});

const mkState = (f0, f1, overrides = {}) => ({
  boss: 0,
  round: 1,
  fighters: [f0, f1],
  teams: [[f0], [f1]],
  active: [0, 0],
  sideState: [{}, {}],
  _roundChoiceKinds: ['attack', 'attack'],
  ...overrides,
});

const mkCtx = (state, self, foe, extra = {}) => ({
  state,
  self,
  foe,
  target: foe,
  side: state.fighters.indexOf(self),
  hook: 'skillEffect',
  approx: false,
  log: () => {},
  random: () => 0.01,
  outgoingMul: 1,
  ampAddPct: 0,
  ampExtraMuls: [],
  damage: (tgt, amt) => {
    const loss = Math.min(tgt.hp, Math.max(0, Math.floor(amt)));
    tgt.hp -= loss;
    return loss;
  },
  heal: (f, amt) => {
    const g = Math.min(f.maxHp - f.hp, Math.max(0, Math.floor(amt)));
    f.hp += g;
    return g;
  },
  applyTrue: (_tgt, amt) => Math.max(0, Math.floor(amt)),
  applyPink: (_tgt, amt) => Math.max(0, Math.floor(amt)),
  clearRound: (f) => {
    const before = (f.effects || []).length;
    f.effects = (f.effects || []).filter(e => e.delay);
    return { cleared: before - f.effects.length, blocked: false };
  },
  blocksStatus: () => false,
  blocksStatDown: () => false,
  canStage: () => true,
  ...extra,
});

test('3613 plugin registration, exclusive SE ownership, and persistent state safety', () => {
  const reg = getSpiritPlugin(MORUIER_3613_ID);
  assert.equal(reg, moruier3613);
  assert.equal(reg.id, 3613);
  assert.equal(reg.soulId, 'effectIcon:1825');
  assert.deepEqual(reg.coreMoveIds, [37195, 37194, 37193, 28646, 26131]);

  // Exclusive SEs ONLY
  const exclusive = Object.keys(reg.sideEffects).map(Number).sort((a, b) => a - b);
  assert.deepEqual(exclusive, [1109, 1680, 1726, 2122, 2123, 2124]);
  for (const id of exclusive) {
    assert.ok(SKILL_EFFECTS.has(id), `SE#${id} must be registered`);
  }
  // Shared SEs MUST NOT be owned by 3613 plugin
  for (const sharedId of [1867, 922, 836]) {
    assert.equal(reg.sideEffects[sharedId], undefined, `shared SE#${sharedId} must not be registered by 3613`);
  }

  // Battle-long persistent keys must NEVER be in STAY_STATE_KEYS
  assert.equal(STAY_STATE_KEYS.has('moruier:cores'), false);
  assert.equal(STAY_STATE_KEYS.has('moruier:blessing'), false);

  // Soul compiler matches effectIcon:1825 text
  const compiled = compileSoulText('回合开始时若对手未选择技能则获得1点灵茉之芯；被击败后使下只精灵获得芳馨之祝');
  assert.equal(compiled.supported, true);
  assert.ok(compiled.families.includes('meta-moruier-3613'));
  assert.equal(compiled.rules.length, 1);
  assert.equal(compiled.rules[0].hook, 'turnStart');
  assert.equal(compiled.rules[0].then[0].op, 'moruierTurnStart');
});

test('3613 soul turnStart branches: attack (PP zero + 1/3 cap), status (dual immunity), none (cores cap 3), boss skip', () => {
  const self = mkFighter({ maxHp: 1175, hp: 1175 });
  const foe = mkFoe();
  const state = mkState(self, foe, { round: 2, _roundChoiceKinds: ['attack', 'attack'] });

  // attack branch
  const firedAtk = PRIMITIVES.moruierTurnStart(null, mkCtx(state, self, foe, { random: () => 0.0 }));
  assert.equal(firedAtk, true);
  assert.equal(foe.moves[0].pp, 0);
  assert.equal(foe.moves[1].pp, 5);
  assert.equal(self.traitState['moruier:capRound'], 2);

  // SKILL_DAMAGE_CAP enforces floor(1175/3) = 391 on attack channel only
  const capped = applyRuleDamageCaps(RULE_CHANNELS.SKILL_DAMAGE_CAP, {
    defender: self, channel: 'attack', ignoreDamageCap: false, state, log: () => {},
  }, 900);
  assert.equal(capped.amount, 391);
  assert.equal(capped.capped, true);
  assert.equal(capped.anyCapPresent, true);

  // pierceable with ignoreDamageCap
  const pierced = applyRuleDamageCaps(RULE_CHANNELS.SKILL_DAMAGE_CAP, {
    defender: self, channel: 'attack', ignoreDamageCap: true, state, log: () => {},
  }, 900);
  assert.equal(pierced.amount, 900);

  // non-attack (attribute) damage is NOT capped
  const attrRes = applyRuleDamageCaps(RULE_CHANNELS.SKILL_DAMAGE_CAP, {
    defender: self, channel: 'attribute', ignoreDamageCap: false, state, log: () => {},
  }, 900);
  assert.equal(attrRes.amount, 900);
  assert.equal(attrRes.anyCapPresent, false);

  // status branch
  state.round = 3;
  state._roundChoiceKinds = ['attack', 'status'];
  assert.equal(PRIMITIVES.moruierTurnStart(null, mkCtx(state, self, foe)), true);
  assert.equal(self.traitState['moruier:statusImmRound'], 3);
  assert.equal(queryRuleAny(RULE_CHANNELS.BLOCKS_STATUS_GLOBAL, { fighter: self, battle: state }), true);
  assert.equal(queryRuleAny(RULE_CHANNELS.BLOCKS_STAT_DOWN, { fighter: self, battle: state }), true);

  // next round immunity expires
  state.round = 4;
  assert.equal(moruierBlocksStatus(self, state), false);
  assert.equal(moruierBlocksStatDown(self, state), false);
  assert.equal(moruierDamageCap(self, 900, { state, isSkillAttackDmg: true }), 900);

  // none branch: increments moruier:cores up to cap 3
  state._roundChoiceKinds = ['attack', 'none'];
  for (let i = 1; i <= 4; i++) {
    state.round = 4 + i;
    assert.equal(PRIMITIVES.moruierTurnStart(null, mkCtx(state, self, foe)), true);
    assert.equal(moruierCores(self), Math.min(3, i));
  }
  assert.equal(moruierCores(self), 3);

  // boss !== 0 skips turnStart
  const bossState = mkState(self, foe, { boss: 1, round: 10, _roundChoiceKinds: ['attack', 'status'] });
  assert.equal(PRIMITIVES.moruierTurnStart(null, mkCtx(bossState, self, foe)), false);
  assert.equal(self.traitState['moruier:statusImmRound'], 3);

  // structuredClone safety
  const cloned = structuredClone(state);
  assert.equal(moruierCores(cloned.fighters[0]), 3);
});

test('3613 PINK_OUTGOING_AMP_PCT scales +10% per core (capped at 30%) for effectIcon:1825 only', () => {
  const m = mkFighter();
  const other = mkFoe({ traitState: { 'moruier:cores': { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 3 } } });
  const noTraits = mkFighter({ traits: [] });

  assert.equal(moruierPinkAmpPct(m), 0);
  assert.equal(queryRuleSum(RULE_CHANNELS.PINK_OUTGOING_AMP_PCT, { source: m }), 0);

  m.traitState['moruier:cores'] = { k: 'counter', a: 1, p: 0, l: 0, b: 1, e: 0, n: 2 };
  assert.equal(moruierPinkAmpPct(m), 20);
  assert.equal(queryRuleSum(RULE_CHANNELS.PINK_OUTGOING_AMP_PCT, { source: m }), 20);

  m.traitState['moruier:cores'].n = 5;
  assert.equal(moruierPinkAmpPct(m), 30);
  assert.equal(queryRuleSum(RULE_CHANNELS.PINK_OUTGOING_AMP_PCT, { source: m }), 30);

  assert.equal(queryRuleSum(RULE_CHANNELS.PINK_OUTGOING_AMP_PCT, { source: other }), 0);
  assert.equal(queryRuleSum(RULE_CHANNELS.PINK_OUTGOING_AMP_PCT, { source: noTraits }), 0);
});

test('3613 defeated blessing handoff via ON_KO_TEAM_EFFECT, ON_FIGHTER_ENTER, and ON_ROUND_LIFECYCLE (boss effective)', () => {
  const m = mkFighter({ hp: 0 });
  m.traitState['moruier:cores'] = { k: 'counter', a: 1, p: 0, l: 0, b: 1, e: 0, n: 2 };
  const ally = mkFoe({ name: '接班队友', maxHp: 1000, hp: 1000, shield: 100, barrier: 50 });
  const foe = mkFoe({ name: '敌方' });
  const state = mkState(m, foe, { boss: 1, round: 3 }); // boss effective!

  assert.equal(hasMoruierSoul(m), true);

  // Non-postDeath phase ignored
  assert.equal(moruierOnDefeated(state, m, 0, () => {}), true);
  assert.deepEqual(state.sideState[0].pendingFangxinBlessing, { turns: 3 });
  delete state.sideState[0].pendingFangxinBlessing;

  runRuleHooks(RULE_CHANNELS.ON_KO_TEAM_EFFECT, { phase: 'preDeath', state, fighter: m, koSide: 0, log: () => {} });
  assert.equal(state.sideState[0].pendingFangxinBlessing, undefined);

  // postDeath registers pending blessing (1 + 2 cores = 3 turns)
  runRuleHooks(RULE_CHANNELS.ON_KO_TEAM_EFFECT, { phase: 'postDeath', state, fighter: m, koSide: 0, log: () => {} });
  assert.deepEqual(state.sideState[0].pendingFangxinBlessing, { turns: 3 });

  // Entering teammate receives +500 shield, +500 barrier, +500 temp maxHp, and 3-turn status immunity
  state.fighters[0] = ally;
  runRuleHooks(RULE_CHANNELS.ON_FIGHTER_ENTER, { state, side: 0, fighter: ally, foe, log: () => {} });
  assert.equal(state.sideState[0].pendingFangxinBlessing, undefined);
  assert.equal(ally.shield, 600);
  assert.equal(ally.barrier, 550);
  assert.equal(ally.maxHp, 1500);
  assert.equal(ally.traitState['moruier:blessing'].l, 3);
  assert.equal(ally.traitState['moruier:blessing'].tempHp, 500);
  assert.equal(queryRuleAny(RULE_CHANNELS.BLOCKS_STATUS_GLOBAL, { fighter: ally, battle: state }), true);

  // Non-postRound phase does NOT tick
  runRuleHooks(RULE_CHANNELS.ON_ROUND_LIFECYCLE, { phase: 'preRound', state, fs: [ally, foe], endOrder: [ally, foe], log: () => {} });
  assert.equal(ally.traitState['moruier:blessing'].l, 3);

  // Tick 3 postRound cycles; on 3rd tick temp maxHp is removed and hp clamped
  ally.hp = 1400;
  runRuleHooks(RULE_CHANNELS.ON_ROUND_LIFECYCLE, { phase: 'postRound', state, fs: [ally, foe], endOrder: [ally, foe], log: () => {} });
  assert.equal(ally.traitState['moruier:blessing'].l, 2);
  runRuleHooks(RULE_CHANNELS.ON_ROUND_LIFECYCLE, { phase: 'postRound', state, fs: [ally, foe], endOrder: [ally, foe], log: () => {} });
  assert.equal(ally.traitState['moruier:blessing'].l, 1);
  runRuleHooks(RULE_CHANNELS.ON_ROUND_LIFECYCLE, { phase: 'postRound', state, fs: [ally, foe], endOrder: [ally, foe], log: () => {} });
  assert.equal(ally.traitState['moruier:blessing'], undefined);
  assert.equal(ally.maxHp, 1000);
  assert.equal(ally.hp, 1000);
  assert.equal(queryRuleAny(RULE_CHANNELS.BLOCKS_STATUS_GLOBAL, { fighter: ally, battle: state }), false);

  // Legacy 3-arg call compatibility on applyMoruierEntryBlessing
  state.sideState[0].pendingFangxinBlessing = { turns: 1 };
  assert.equal(applyMoruierEntryBlessing(state, 0, () => {}), true);
  assert.equal(ally.maxHp, 1500);
  assert.equal(tickMoruierBlessingTurnEnd(ally, () => {}), true);
  assert.equal(ally.maxHp, 1000);
});

test('3613 exclusive SEs: 2122, 1726, 2124, 2123, 1680, 1109', () => {
  const mkHelpers = () => ({
    grantTurn(target, id, turns, extra = {}) {
      target.effects.push({ id, kind: 'turn', turns, hits: null, shield: null, bind: 'self', ...extra });
    },
    buffAll(_c, delta, target) {
      let changed = false;
      for (const k of ['atk', 'def', 'spAtk', 'spDef', 'spd', 'accuracy']) {
        const next = Math.max(-6, Math.min(6, (target.stages[k] ?? 0) + delta));
        if (next !== target.stages[k]) {
          target.stages[k] = next;
          changed = true;
        }
      }
      return changed;
    },
    skillDrain(c, target, amt) {
      const removed = c.damage(target, amt, { channel: 'percent', source: c.self });
      const gained = c.heal(c.self, amt);
      return { removed, gained };
    },
    logDrain() {},
  });

  // SE#2122: +300 barrier & barrierBreakPp effect
  {
    const self = mkFighter();
    const foe = mkFoe();
    const c = mkCtx(mkState(self, foe), self, foe, { hook: 'afterAttack' });
    assert.equal(SKILL_EFFECTS.get(2122).apply(c, [300, 5]), true);
    assert.equal(self.barrier, 300);
    assert.equal(self.effects.some(e => e.id === 2122 && e.spec?.op === 'barrierBreakPp' && e.spec.pp === 5), true);
  }

  // SE#1726: steals foe stat-up and delays priority -3; if foe had no stat-up, drops all -1
  {
    const self = mkFighter();
    const foe = mkFoe({ stages: { ...createEmptyStages(), atk: 2 } });
    const h = mkHelpers();
    const c1 = mkCtx(mkState(self, foe), self, foe, { hook: 'skillEffect' });
    assert.equal(SKILL_EFFECTS.get(1726).apply(c1, [2, 3, 1], h), true);
    assert.equal(self.stages.atk, 2);
    assert.equal(foe.stages.atk, 0);
    assert.equal(foe.effects.some(e => e.id === 1726 && e.delay === 1 && e.spec?.op === 'priority' && e.spec.a === -3), true);

    const foe2 = mkFoe();
    const c2 = mkCtx(mkState(self, foe2), self, foe2, { hook: 'skillEffect' });
    assert.equal(SKILL_EFFECTS.get(1726).apply(c2, [2, 3, 1], h), true);
    assert.equal(foe2.stages.atk, -1);
    assert.equal(foe2.stages.spd, -1);
  }

  // SE#2124: 50% double damage (extra mul), doubled to 100% when self up or foe down
  {
    const self = mkFighter({ stages: { ...createEmptyStages(), spAtk: 1 } });
    const foe = mkFoe();
    const c = mkCtx(mkState(self, foe), self, foe, { hook: 'outgoing', random: () => 0.99 });
    assert.equal(SKILL_EFFECTS.get(2124).apply(c, [50]), true);
    assert.deepEqual(c.ampExtraMuls, [2]);
    assert.equal(c.outgoingMul, 2);
  }

  // SE#2123: clear round -> 感染 + cores bonus statuses; no round effect -> drain 1/3 maxHp
  {
    const self = mkFighter({ hp: 500, maxHp: 1200 });
    self.traitState['moruier:cores'] = { k: 'counter', a: 1, p: 0, l: 0, b: 1, e: 0, n: 1 };
    const foe = mkFoe({ effects: [{ id: 999, kind: 'turn', turns: 2, spec: { op: 'dummy' } }] });
    const c1 = mkCtx(mkState(self, foe), self, foe, { hook: 'skillEffect' });
    assert.equal(SKILL_EFFECTS.get(2123).apply(c1, [3]), true);
    const sids = foe.statuses.map(s => s.id).sort((a, b) => a - b);
    assert.deepEqual(sids, [1, 13]); // 1=中毒 (1 core) + 13=感染

    const foe2 = mkFoe({ hp: 900, maxHp: 900 });
    const c2 = mkCtx(mkState(self, foe2), self, foe2, { hook: 'skillEffect' });
    assert.equal(SKILL_EFFECTS.get(2123).apply(c2, [3]), true);
    assert.equal(foe2.hp, 600);
    assert.equal(self.hp, 800);
  }

  // SE#1680: +200 true damage only when foe has no abnormal status
  {
    const self = mkFighter();
    const foe = mkFoe({ hp: 1000 });
    const c1 = mkCtx(mkState(self, foe), self, foe, { hook: 'afterAttack' });
    assert.equal(SKILL_EFFECTS.get(1680).apply(c1, [200]), true);
    assert.equal(foe.hp, 800);

    foe.statuses = [{ id: 13, turns: 2 }];
    assert.equal(SKILL_EFFECTS.get(1680).apply(c1, [200]), false);
    assert.equal(foe.hp, 800);
  }

  // SE#1109: grants onStatUpClearedDrain turn effect
  {
    const self = mkFighter();
    const foe = mkFoe();
    const c = mkCtx(mkState(self, foe), self, foe, { hook: 'afterAttack' });
    assert.equal(SKILL_EFFECTS.get(1109).apply(c, [3, 3]), true);
    assert.equal(self.effects.some(e => e.id === 1109 && e.turns === 3 && e.spec?.op === 'onStatUpClearedDrain' && e.spec.denom === 3), true);
  }
});

test('SE#922 (turnEndReflectDown) live-capture parity (match_20261212_131606_07 T4): clears own stat-downs even when foe is immune, and reflects when not immune', () => {
  // Case 1: opponent is stat-down immune -> 3613 still clears own stat-downs (foe stays unchanged)
  {
    const self = mkFighter({
      stages: { ...createEmptyStages(), atk: -2, def: -1 },
      effects: [{ id: 922, kind: 'turn', turns: 4, spec: { op: 'turnEndReflectDown' } }],
    });
    const foe = mkFoe();
    const ctx = mkCtx(mkState(self, foe), self, foe, {
      blocksStatDown: tgt => tgt === foe,
      canStage: (tgt, delta) => !(tgt === foe && delta < 0),
    });
    procTurnEndEffects(self, ctx);
    assert.equal(self.stages.atk, 0, 'own atk down is cleared even when foe is stat-down immune (live verified)');
    assert.equal(self.stages.def, 0, 'own def down is cleared even when foe is stat-down immune (live verified)');
    assert.equal(foe.stages.atk, 0);
    assert.equal(foe.stages.def, 0);
  }

  // Case 2: opponent CAN receive stat-downs -> 3613 clears and reflects them
  {
    const self = mkFighter({
      stages: { ...createEmptyStages(), atk: -2, def: -1 },
      effects: [{ id: 922, kind: 'turn', turns: 4, spec: { op: 'turnEndReflectDown' } }],
    });
    const foe = mkFoe();
    const ctx = mkCtx(mkState(self, foe), self, foe);
    procTurnEndEffects(self, ctx);
    assert.equal(self.stages.atk, 0, 'own atk down must be cleared when reflection succeeds');
    assert.equal(self.stages.def, 0, 'own def down must be cleared when reflection succeeds');
    assert.equal(foe.stages.atk, -2, 'foe atk must receive reflected -2');
    assert.equal(foe.stages.def, -1, 'foe def must receive reflected -1');
  }
});
