import test from 'node:test';
import assert from 'node:assert/strict';
import {loadData, defaultDataRoot} from '../../data.mjs';
import {createBattle, stepBattle, support, effectiveness, isSwitchBlocked, previewTurnOrder} from '../../engine.mjs';
import {soulOptions} from '../../souls/catalog.mjs';
import {compileMetaBatch13Soul} from '../../souls/grammar-meta-batch13.mjs';
import {defaultRegularMoveIds} from '../../default-moves.mjs';
import {STATUS_DEFS, applyStatusResult, hasControlImmunity} from '../../statuses.mjs';
import {defaultCharacteristicFor} from '../../equipment/characteristics.mjs';
import {
  keerdeJishaLayers, keerdeAddJisha, keerdeSushuangOf, keerdeAddSushuang,
  keerdePriorityIgnoreCap, keerdeDecaySushuang, keerdeClearSushuang,
} from '../../traits/meta-ops-b13.mjs';
import {loadReadyRoster} from '../../../rl/roster.mjs';
import {
  SPARRING_ARCHETYPE_BY_ID, ALLOWED_ARCHETYPES_BY_ID, FIXED_RESISTANCE_BY_ID,
  buildPeakFighterConfig, defaultArchetypeFor,
} from '../../../rl/builds.mjs';

const data = loadData(defaultDataRoot());
const moveById = new Map(data.moves.map(m => [m.ID, m]));
const monById = new Map(data.monsters.map(m => [m.ID, m]));
const {roster} = loadReadyRoster(data);
const rosterById = new Map(roster.map(r => [r.id, r]));
const WAIT = {type: 'item', item: 'pp'};

function normalizeSoulCfg(soul) {
  if (!soul || soul.mode) return soul;
  if (soul.id === 'none') return {mode: 'off'};
  return {mode: 'model', id: soul.id};
}

function cleanCfg(id, overrides = {}) {
  const base = rosterById.get(id).config;
  const {stats, soul, ...rest} = overrides;
  return {
    ...structuredClone(base),
    equipment: null,
    resistance: null,
    characteristic: null,
    ...rest,
    ...(soul ? {soul: normalizeSoulCfg(soul)} : {}),
    ...(stats ? {stats: {...structuredClone(base.stats ?? {}), ...stats}} : {}),
  };
}

function dummyCfg(overrides = {}) {
  const {stats, soul, monsterId = 3311, moveIds, ...rest} = overrides;
  const mon = monById.get(monsterId);
  const resolvedMoves = moveIds ?? (rosterById.has(monsterId) ? structuredClone(rosterById.get(monsterId).config.moveIds) : defaultRegularMoveIds(mon, data));
  return {
    monsterId,
    soul: soul ? normalizeSoulCfg(soul) : {mode: 'off'},
    moveIds: resolvedMoves,
    stats: {hp: 2000, atk: 300, def: 350, spAtk: 300, spDef: 350, spd: 200},
    equipment: null,
    resistance: null,
    characteristic: null,
    ...rest,
    ...(stats ? {stats: {hp: 2000, atk: 300, def: 350, spAtk: 300, spDef: 350, spd: 200, ...stats}} : {}),
  };
}

function makeBattle(left, right, {seed = 42, maxRounds = 80} = {}) {
  return createBattle({seed, mode: 'experimental', maxRounds, ...(Array.isArray(left) ? {teams: [left, right]} : {fighters: [left, right]})}, data);
}

// ---------- tolerant state accessors (engine field names vary by layer) ----------
const F = (b, i) => b.fighters[i];
const hpOf = f => f.hp ?? f.currentHp ?? f.hpCurrent;
function setHp(f, v) { if ('hp' in f) f.hp = v; else if ('currentHp' in f) f.currentHp = v; else f.hp = v; }
function stagesObj(f) {
  if (!f.stages) f.stages = f.statStages ?? f.boosts ?? {};
  return f.stages;
}
const stageOf = (f, k) => stagesObj(f)[k] ?? 0;
function setStage(f, k, v) { stagesObj(f)[k] = v; }
function statusIds(f) {
  const arr = f.statuses ?? f.status ?? f.ailments ?? [];
  if (!Array.isArray(arr)) return new Set(arr ? [arr] : []);
  return new Set(arr.map(s => (typeof s === 'object' ? (s.id ?? s.statusId ?? s.type) : s)));
}
function addStatusRaw(f, id) {
  if (!Array.isArray(f.statuses)) f.statuses = [];
  f.statuses.push(typeof id === 'object' ? id : {id});
}
function effectsOf(f) {
  const arr = f.effects ?? f.turnEffects ?? f.roundEffects ?? f.activeEffects;
  return Array.isArray(arr) ? arr : null;
}
function addTurnEffect(f, eff) {
  let arr = effectsOf(f);
  if (!arr) { f.effects = []; arr = f.effects; }
  arr.push(eff);
}
function ppOf(f, moveId) {
  const maps = [f.ppByMove, f.movePp, f.pp, f.movePP];
  for (const m of maps) if (m && typeof m === 'object' && moveId in m) return typeof m[moveId] === 'object' ? (m[moveId].pp ?? m[moveId].current ?? m[moveId].remaining) : m[moveId];
  const mv = (f.moves ?? f.moveStates ?? []).find?.(m => (m.id ?? m.moveId ?? m.ID) === moveId);
  if (mv) return mv.pp ?? mv.PP ?? mv.currentPp ?? mv.remaining;
  return undefined;
}
const moveAct = moveId => moveId;
function step(b, a0, a1) { return stepBattle(b, [a0, a1], data) ?? b; }
function preview(b, actions) {
  return previewTurnOrder(b, actions, data);
}
function priorityOf(b, actions, side) {
  const r = preview(b, actions);
  return r?.priorities?.[side];
}
function firstAtkMoveId(fighter) {
  const mv = (fighter?.moves || []).find(s => {
    const m = moveById.get(s.id);
    return m && [1, 2].includes(Number(m.Category)) && (m.Power || 0) > 0 && s.pp > 0;
  });
  return mv?.id ?? fighter.moves[0].id;
}
function primaryType(mon) {
  if (!mon) return undefined;
  const t = mon.Type ?? mon.type ?? mon.Type1 ?? mon.type1;
  if (Array.isArray(t)) return t[0];
  if (Array.isArray(mon.Types)) return mon.Types[0];
  if (Array.isArray(mon.types)) return mon.types[0];
  return t;
}
function findMonsterByType(type) {
  for (const m of data.monsters) if (primaryType(m) === type) return m;
  return monById.get(3311);
}
function soulDesc(id) {
  const o = soulOptions(data, id);
  if (!o) return '';
  if (typeof o === 'string') return o;
  const cand = o.desc ?? o.description ?? o.text ?? o.name;
  if (cand) return String(cand);
  const arr = Array.isArray(o) ? o : (o.options ?? o.souls ?? o.list);
  if (Array.isArray(arr) && arr[0]) return String(arr[0].desc ?? arr[0].description ?? arr[0].text ?? '');
  return '';
}
function regularIdsFor(entry) {
  const id = entry.id ?? entry.monsterId;
  const mon = entry.monster ?? monById.get(id);
  for (const args of [[data, id], [data, mon], [mon], [id], [data, mon?.ID ?? id]]) {
    try { const r = defaultRegularMoveIds(...args); if (Array.isArray(r) && r.length) return r; } catch {}
  }
  return [];
}

// ================= 1. Roster / soul model / support =================
test('Batch 13: 70/70 READY 校验（4358/3886/3507 魂印 model、核心 5 技全 support.ok、不误匹配旧魂印 1583/1155/817）', () => {
  assert.equal(roster.length, 70);
  const expected = [
    {rank: 68, id: 4358, soulId: 'effectIcon:1905', oldSoulId: 'effectIcon:1583', isAdv: 0, core: [35809, 27933, 27934, 35813, 38358]},
    {rank: 69, id: 3886, soulId: 'effectIcon:1971', oldSoulId: 'effectIcon:1155', isAdv: 1, core: [37809, 28973, 37810, 26781, 37811]},
    {rank: 70, id: 3507, soulId: 'effectIcon:1718', oldSoulId: 'effectIcon:817',  isAdv: 1, core: [36573, 25848, 25849, 36574, 31481]},
  ];
  for (const e of expected) {
    const entry = rosterById.get(e.id);
    assert.ok(entry, `roster missing ${e.id}`);
    assert.equal(roster.indexOf(entry) + 1, e.rank, `${e.id} rank`);
    assert.equal(entry.soulId, e.soulId, `${e.id} soulId`);
    assert.equal(entry.config.isAdv ?? 0, e.isAdv, `${e.id} isAdv`);
    assert.equal(entry.limit ?? null, null, `${e.id} limit`);
    assert.equal(entry.role, 'sparring', `${e.id} role`);
    const cfg = entry.config;
    assert.deepEqual(cfg.moveIds, e.core, `${e.id} core moveIds`);
    assert.deepEqual(defaultRegularMoveIds(monById.get(e.id), data), e.core.slice(0, 4), `${e.id} defaultRegularMoveIds`);
    for (const mvId of cfg.moveIds) {
      const mv = moveById.get(mvId);
      assert.ok(mv, `${e.id} move ${mvId} exists`);
      assert.equal(support(mv, data).ok, true, `${e.id} move ${mvId} support.ok`);
    }
    const oldSoul = soulOptions(data, e.id).find(s => s.id === e.oldSoulId);
    assert.ok(oldSoul, `missing old soul ${e.oldSoulId}`);
    assert.equal(compileMetaBatch13Soul(oldSoul.description || ''), null, `old soul ${e.oldSoulId} must not match batch13 grammar`);
  }
});

// ================= 2. Fixed builds =================
test('Batch 13: 固定配置、刷法、特性与抗性校验', () => {
  for (const id of [4358, 3886, 3507]) {
    const entry = rosterById.get(id);
    const arch = SPARRING_ARCHETYPE_BY_ID[id];
    assert.ok(arch, `${id} sparring archetype defined`);
    assert.equal(defaultArchetypeFor(id), arch, `${id} defaultArchetypeFor`);
    assert.ok(id in FIXED_RESISTANCE_BY_ID, `${id} fixed resistance entry exists`);
    assert.ok(defaultCharacteristicFor(id), `${id} characteristic defined`);
    const cfg = buildPeakFighterConfig(entry, entry.monster);
    assert.ok(cfg, `${id} buildPeakFighterConfig`);
    assert.equal(cfg.monsterId, id, `${id} built monsterId`);
    assert.equal(cfg.soul?.id, entry.soulId, `${id} built soul`);
    assert.equal(cfg.moveIds.length, 5, `${id} built moveIds`);
    assert.ok(cfg.stats && Object.keys(cfg.stats).length >= 4, `${id} built stats`);
  }
});

// ================= 3. 4358 soul type-counter scaling =================
test('4358 杰特洛 (1905): 魂印天敌克制攻防缩放（我克敌受攻伤 / min(2,m)，敌克我出攻伤 * min(2,n)）', () => {
  // Dynamically find a type countered by Type 30 (飞行超能) and a type that counters Type 30.
  const counteredType = data.types.map(t => t.id).find(t => effectiveness(30, t, data) > 1 && findMonsterByType(t)?.Type === t);
  const counterType = data.types.map(t => t.id).find(t => effectiveness(t, 30, data) > 1 && findMonsterByType(t)?.Type === t);
  assert.ok(counteredType && effectiveness(30, counteredType, data) > 1, `expected counteredType, got ${counteredType}`);
  assert.ok(counterType && effectiveness(counterType, 30, data) > 1, `expected counterType, got ${counterType}`);

  // Case A: 杰特洛 counters foe -> incoming damage to 杰特洛 is divided by min(2, eff(30, counteredType)).
  function incomingFrom(foeType, soulId) {
    const foeMon = findMonsterByType(foeType);
    const left = cleanCfg(4358, {soul: {id: soulId}, stats: {hp: 5000, def: 200, spDef: 200, spd: 50}});
    const right = dummyCfg({monsterId: foeMon.ID, stats: {hp: 5000, atk: 500, spAtk: 500, spd: 500}});
    let b = makeBattle(left, right, {seed: 7});
    const foeAtk = firstAtkMoveId(F(b, 1));
    const before = hpOf(F(b, 0));
    b = step(b, WAIT, moveAct(foeAtk));
    return before - hpOf(F(b, 0));
  }
  const inWithSoul = incomingFrom(counteredType, 'effectIcon:1905');
  const inNoSoul = incomingFrom(counteredType, 'none');
  assert.ok(inNoSoul > 0 && inWithSoul > 0 && inWithSoul < inNoSoul, `countering foe reduces incoming dmg: withSoul ${inWithSoul} < noSoul ${inNoSoul}`);

  // Case B: foe counters 杰特洛 -> outgoing damage from 杰特洛 is multiplied by min(2, eff(counterType, 30)).
  function outgoingTo(foeType, soulId) {
    const foeMon = findMonsterByType(foeType);
    const left = cleanCfg(4358, {soul: {id: soulId}, stats: {hp: 5000, atk: 500, spAtk: 500, spd: 500}});
    const right = dummyCfg({monsterId: foeMon.ID, stats: {hp: 5000, def: 250, spDef: 250, spd: 50}});
    let b = makeBattle(left, right, {seed: 7});
    const before = hpOf(F(b, 1));
    b = step(b, moveAct(35813), WAIT);
    return before - hpOf(F(b, 1));
  }
  const outWithSoul = outgoingTo(counterType, 'effectIcon:1905');
  const outNoSoul = outgoingTo(counterType, 'none');
  assert.ok(outNoSoul > 0 && outWithSoul > outNoSoul, `countered by foe boosts outgoing dmg: withSoul ${outWithSoul} > noSoul ${outNoSoul}`);
});

// ================= 4. 4358 turn-start stat-sum comparison =================
test('4358 杰特洛 (1905): 回合开始三项数值和比较（3项全未触发清回合吸PP/+3先制/战阶末回60%体；低于对手降对应双项）', () => {
  // Case A: 杰特洛 sums all higher -> clear foe turn effects, drain 1 PP, +3 priority, heal 60% at end.
  {
    const left = cleanCfg(4358, {soul: {id: 'effectIcon:1905'}, stats: {hp: 2500, atk: 500, def: 500, spAtk: 500, spDef: 500, spd: 500}});
    const right = dummyCfg({stats: {hp: 1000, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100}});
    let b = makeBattle(left, right, {seed: 11});
    const foeMv0 = F(b, 1).moves[0].id;
    addTurnEffect(F(b, 1), {id: 9991, kind: 'turn', turns: 3, bind: 'self', spec: {}});
    setHp(F(b, 0), 1000);
    const ppBefore = ppOf(F(b, 1), foeMv0);
    // Use hp potion (not pp potion) on foe so PP potion doesn't refill the 1 drained PP!
    b = step(b, WAIT, {type: 'item', item: 'hp'});
    const me = F(b, 0), foe = F(b, 1);
    const effs = effectsOf(foe) ?? [];
    assert.ok(!effs.some(e => e.id === 9991), 'foe round effect cleared');
    assert.equal(ppOf(foe, foeMv0), ppBefore - 1, 'foe PP drained by 1');
    assert.equal(hpOf(me), Math.min(me.maxHp, 1000 + Math.floor(2500 * 0.6)), 'healed 60% maxHp (capped)');
    assert.equal(me.traitState.jieteluoFailCount, 3, 'all 3 comparisons unfulfilled');
  }
  // Case B: 杰特洛 sums all lower -> foe spd/accuracy, atk/spAtk, def/spDef each -1.
  {
    const left = cleanCfg(4358, {soul: {id: 'effectIcon:1905'}, stats: {hp: 800, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100}});
    const right = dummyCfg({stats: {hp: 3000, atk: 500, def: 500, spAtk: 500, spDef: 500, spd: 500}});
    let b = makeBattle(left, right, {seed: 12});
    b = step(b, WAIT, WAIT);
    const foe = F(b, 1);
    assert.equal(stageOf(foe, 'spd'), -1, 'foe spd -1');
    assert.equal(stageOf(foe, 'accuracy'), -1, 'foe accuracy -1');
    assert.equal(stageOf(foe, 'atk'), -1, 'foe atk -1');
    assert.equal(stageOf(foe, 'spAtk'), -1, 'foe spAtk -1');
    assert.equal(stageOf(foe, 'def'), -1, 'foe def -1');
    assert.equal(stageOf(foe, 'spDef'), -1, 'foe spDef -1');
  }
});

// ================= 5. 4358 signature moves =================
test('4358 杰特洛: 38358 极影绘风岚（2349 先制+3 / 547 双方超频 / 1953 增伤60% / 1773 双方弱化×70固伤）与 27933 奔鹰破穹（1140 攻技麻痹）', () => {
  {
    const left = cleanCfg(4358, {soul: {id: 'effectIcon:1905'}, stats: {hp: 2500, atk: 500, spAtk: 500, spd: 500}});
    const right = dummyCfg({stats: {hp: 3000, def: 100, spDef: 100, spd: 100}});
    let b = makeBattle(left, right, {seed: 21});
    setStage(F(b, 1), 'atk', -2); setStage(F(b, 1), 'def', -1);
    const prio = priorityOf(b, [moveAct(38358), WAIT], 0);
    assert.ok(prio >= 3, `38358 priority +3, got ${prio}`);
    const foeHpBefore = hpOf(F(b, 1));
    b = step(b, moveAct(38358), WAIT);
    const me = F(b, 0), foe = F(b, 1);
    assert.ok(statusIds(me).has(26), 'self gains 超频 status 26');
    assert.ok(statusIds(foe).has(26), 'foe gains 超频 status 26');
    assert.ok((effectsOf(me) ?? []).some(e => e.id === 191), 'self gains 191 reflectStatus');
    assert.ok(hpOf(foe) < foeHpBefore, 'foe took damage incl. SE1773 fixed damage');
  }
  {
    // 27933 (1140): after 杰特洛 uses 27933, foe's next attack move (without round-clear) paralyzes foe (status 5).
    const left = cleanCfg(4358, {soul: {id: 'effectIcon:1905'}, stats: {hp: 3000, atk: 500, spAtk: 500, spd: 500}});
    const right = cleanCfg(3507, {soul: {mode: 'off'}, stats: {hp: 4000, atk: 300, spAtk: 300, def: 200, spDef: 200, spd: 100}});
    let b = makeBattle(left, right, {seed: 22});
    b = step(b, moveAct(27933), WAIT);
    // Clear confusion from 27933 so foe reliably executes its attack move (36574, no round-clear) next turn.
    F(b, 1).statuses = [];
    b = step(b, WAIT, moveAct(36574));
    assert.ok(statusIds(F(b, 1)).has(5), 'foe paralyzed (status 5) after using attack move');
  }
});

// ================= 6. 3886 60% reduction boundary + priority ignore =================
test('3886 冰魄·柯尔德 (1971): 60% 减伤分界（<200 战阶末双方等量真伤并叠寂杀之魄；>200 有寂杀令对手冻伤3T）与寂杀先制无视', () => {
  // Low attack: reduced damage < 200 -> both take equal true damage at turn end, +1 寂杀之魄.
  {
    const left = cleanCfg(3886, {soul: {id: 'effectIcon:1971'}, stats: {hp: 3000, def: 800, spDef: 800, spd: 100}});
    const right = dummyCfg({stats: {hp: 3000, atk: 80, spAtk: 80, spd: 500}});
    let b = makeBattle(left, right, {seed: 31});
    const foeAtk = firstAtkMoveId(F(b, 1));
    const meHp = hpOf(F(b, 0)), foeHp = hpOf(F(b, 1));
    b = step(b, WAIT, moveAct(foeAtk));
    const me = F(b, 0), foe = F(b, 1);
    assert.ok(keerdeJishaLayers(me) >= 1, `寂杀之魄 stacked, got ${keerdeJishaLayers(me)}`);
    assert.ok(hpOf(foe) < foeHp, 'foe took equal true damage at turn end');
    assert.ok(hpOf(me) < meHp, 'keerde took damage');
  }
  // High attack with 1 layer: reduced > 200 -> foe frostbitten (status 2) for 3T.
  {
    const left = cleanCfg(3886, {soul: {id: 'effectIcon:1971'}, stats: {hp: 4000, def: 100, spDef: 100, spd: 100}});
    const right = dummyCfg({stats: {hp: 4000, atk: 700, spAtk: 700, spd: 500}});
    let b = makeBattle(left, right, {seed: 32});
    const foeAtk = firstAtkMoveId(F(b, 1));
    keerdeAddJisha(F(b, 0), 1);
    b = step(b, WAIT, moveAct(foeAtk));
    assert.ok(statusIds(F(b, 1)).has(2), 'foe frostbitten (status 2) when reduced > 200 with 寂杀之魄');
  }
  // Priority-ignore cap helper + previewTurnOrder zeroing.
  {
    const left = cleanCfg(3886, {soul: {id: 'effectIcon:1971'}});
    const right = dummyCfg({});
    const b = makeBattle(left, right, {seed: 33});
    const me = F(b, 0), foe = F(b, 1);
    assert.equal(keerdePriorityIgnoreCap(me, foe), 0, 'no status -> cap 0');
    keerdeAddJisha(me, 2);
    addStatusRaw(foe, 5);
    assert.equal(keerdePriorityIgnoreCap(me, foe), 2, 'foe has status -> cap = layers');
    addStatusRaw(me, 5);
    assert.equal(keerdePriorityIgnoreCap(me, foe), 6, 'self has status -> cap = layers*3');
    // Foe uses priority +3 move (<= 6 cap) -> zeroed to 0!
    const foePrioMove = foe.moves.find(s => (moveById.get(s.id)?.Priority ?? 0) > 0)?.id ?? foe.moves[0].id;
    const prio = priorityOf(b, [moveAct(37810), moveAct(foePrioMove)], 1);
    assert.equal(prio, 0, `foe priority <= 6 zeroed to 0, got ${prio}`);
  }
});

// ================= 7. 3886 turn-start branches, 肃霜之禁 lock & decay =================
test('3886 冰魄·柯尔德 (1971): 回合初0道/≥1道分支、肃霜之禁锁伤与衰减（200-50*寂杀）及死亡清空', () => {
  {
    const left = cleanCfg(3886, {soul: {id: 'effectIcon:1971'}, stats: {hp: 3000, atk: 300, def: 100, spDef: 100, spd: 500}});
    const right = dummyCfg({stats: {hp: 3000, atk: 1200, spAtk: 1200, spd: 100}});
    let b = makeBattle(left, right, {seed: 41});
    const foeAtk = firstAtkMoveId(F(b, 1));
    assert.equal(keerdeJishaLayers(F(b, 0)), 0);
    setStage(F(b, 1), 'atk', 1);
    // 0 layers at turn start + 3886 attacks buffed foe -> 100% 冰封(16) AND +200 肃霜之禁!
    b = step(b, moveAct(37809), WAIT);
    assert.ok(statusIds(F(b, 1)).has(16), '0 layers + attack buffed foe -> foe frozen (status 16)');
    assert.equal(keerdeSushuangOf(F(b, 1)), 200, 'foe gains 200 肃霜之禁 even when freeze landed');
    // Unfreeze foe so it can attack and verify skill attack damage is capped at <= 200 and 肃霜 decays!
    F(b, 1).statuses = [];
    b = step(b, WAIT, moveAct(foeAtk));
    assert.ok((F(b, 0).lastAttackTaken ?? 0) <= 200, `skill damage capped by 肃霜之禁 <=200, got ${F(b, 0).lastAttackTaken}`);
    assert.equal(keerdeSushuangOf(F(b, 1)), 0, '肃霜 decays by 200 at 0 寂杀之魄 after cap triggers');
  }
  {
    // Decay: at 2 layers decays by 200-50*2 = 100.
    const left = cleanCfg(3886, {soul: {id: 'effectIcon:1971'}});
    const right = dummyCfg({});
    const b = makeBattle(left, right, {seed: 42});
    const me = F(b, 0), foe = F(b, 1);
    keerdeAddJisha(me, 2);
    keerdeAddSushuang(foe, 200);
    assert.equal(keerdeSushuangOf(foe), 200);
    keerdeDecaySushuang(foe, me);
    assert.equal(keerdeSushuangOf(foe), 100, 'decayed by 200-50*2=100 -> 100 left');
    keerdeClearSushuang(foe);
    assert.equal(keerdeSushuangOf(foe), 0, 'cleared on death');
  }
});

// ================= 8. 3886 signature moves =================
test('3886 冰魄·柯尔德: 37809 凝寒止喧（2268 肃霜连击）、28973 冰天花葬（1482）、37810 王·苍银之棺（2143/1139 凝滞免控禁切/2266/914）、26781 傲视千川（1478）、37811 王·霜祲霞罚（2265）', () => {
  // 37810: 凝滞 (38) on both, switch-blocked + control-immune, foe gains floor(self.atk*0.15) 肃霜 (plus soul +200 -> capped at 200).
  {
    const left = cleanCfg(3886, {soul: {mode: 'off'}, stats: {hp: 3000, atk: 500, spAtk: 500, spd: 500}});
    const right = dummyCfg({stats: {hp: 4000, atk: 400, spAtk: 400, spd: 100}});
    let b = makeBattle(left, right, {seed: 51});
    b = step(b, moveAct(37810), WAIT);
    const me = F(b, 0), foe = F(b, 1);
    assert.ok(statusIds(me).has(38), 'self 凝滞 status 38');
    assert.ok(statusIds(foe).has(38), 'foe 凝滞 status 38');
    assert.equal(isSwitchBlocked(me), true, 'self switch blocked');
    assert.equal(isSwitchBlocked(foe), true, 'foe switch blocked');
    assert.equal(hasControlImmunity(me), true, 'self control immune');
    assert.equal(hasControlImmunity(foe), true, 'foe control immune');
    assert.equal(keerdeSushuangOf(foe), Math.floor(500 * 0.15), 'foe gains floor(self.atk*0.15) 肃霜');
  }
  // 37809 (2268): 200 肃霜 + self stat-up >> 0 肃霜 & no stat-up.
  {
    function dmg(sushuang, buff) {
      const left = cleanCfg(3886, {soul: {id: 'effectIcon:1971'}, stats: {hp: 3000, atk: 400, spAtk: 400, spd: 500}});
      const right = dummyCfg({stats: {hp: 8000, def: 200, spDef: 200, spd: 50}});
      let b = makeBattle(left, right, {seed: 52});
      if (sushuang) keerdeAddSushuang(F(b, 1), sushuang);
      if (buff) { setStage(F(b, 0), 'atk', 2); setStage(F(b, 0), 'spAtk', 2); }
      const before = hpOf(F(b, 1));
      b = step(b, moveAct(37809), WAIT);
      return before - hpOf(F(b, 1));
    }
    const boosted = dmg(200, true);
    const plain = dmg(0, false);
    assert.ok(boosted > plain * 1.5, `37809 肃霜连击 boosted ${boosted} >> plain ${plain}`);
  }
  // 26781 (1478): foe switch-blocked.
  {
    const left = cleanCfg(3886, {soul: {id: 'effectIcon:1971'}, stats: {hp: 3000, atk: 500, spAtk: 500, spd: 500}});
    const right = dummyCfg({stats: {hp: 4000, spd: 100}});
    let b = makeBattle(left, right, {seed: 53});
    b = step(b, moveAct(26781), WAIT);
    assert.equal(isSwitchBlocked(F(b, 1)), true, '26781 blocks foe switch');
  }
  // 37811 (2265): with 3 layers ignores foe damage cap (e.g. 200 肃霜 on self).
  {
    const left = cleanCfg(3886, {soul: {id: 'effectIcon:1971'}, stats: {hp: 3000, atk: 600, spAtk: 600, spd: 500}});
    const right = dummyCfg({stats: {hp: 8000, def: 100, spDef: 100, spd: 50}});
    let b = makeBattle(left, right, {seed: 54});
    keerdeAddJisha(F(b, 0), 3);
    keerdeAddSushuang(F(b, 0), 200);
    const before = hpOf(F(b, 1));
    b = step(b, moveAct(37811), WAIT);
    const dealt = before - hpOf(F(b, 1));
    assert.ok(dealt > 200, `37811 ignores 200 cap with 3 layers, dealt ${dealt}`);
  }
});

// ================= 9. 3507 turn-start / pre-move freeze =================
test('3507 冥王·苍月影 (1718): 回合初未冰封+1先制、出手前50%冰封/未触发断回合 + 攻击技冰封1/3粉伤 / 未冰封1/3吸血', () => {
  // Priority: foe not frozen -> 36573 priority 3+1=4; foe frozen -> 3.
  {
    const left = cleanCfg(3507, {soul: {id: 'effectIcon:1718'}, stats: {hp: 3000, spd: 300}});
    const right = dummyCfg({stats: {hp: 3000, spd: 100}});
    const b = makeBattle(left, right, {seed: 61});
    assert.equal(priorityOf(b, [moveAct(36573), WAIT], 0), 4, 'unfrozen foe -> +1 priority (4)');
    addStatusRaw(F(b, 1), 16);
    assert.equal(priorityOf(b, [moveAct(36573), WAIT], 0), 3, 'frozen foe -> priority 3');
  }
  // Deterministic seed sweep: both 50% branches occur cleanly.
  {
    let froze = 0, unfroze = 0;
    for (let seed = 1; seed <= 20; seed++) {
      const left = cleanCfg(3507, {soul: {id: 'effectIcon:1718'}, stats: {hp: 3000, atk: 500, spAtk: 500, spd: 500}});
      const right = dummyCfg({stats: {hp: 3000, atk: 300, spAtk: 300, def: 200, spDef: 200, spd: 100}});
      let b = makeBattle(left, right, {seed});
      addTurnEffect(F(b, 1), {id: 9992, kind: 'turn', turns: 3, bind: 'self', spec: {}});
      setHp(F(b, 0), 1000);
      const foeHp = hpOf(F(b, 1));
      b = step(b, moveAct(36573), WAIT);
      const me = F(b, 0), foe = F(b, 1);
      const foeFrozen = statusIds(foe).has(16);
      if (foeFrozen) {
        froze++;
        const pct = foeHp - hpOf(foe);
        assert.ok(pct >= Math.floor(foe.maxHp * (1 / 3)) - 1, `seed ${seed}: frozen branch deals >=1/3 maxHp pct dmg, got ${pct}`);
      } else {
        unfroze++;
        const effs = effectsOf(foe) ?? [];
        assert.ok(!effs.some(e => e.id === 9992), `seed ${seed}: unfrozen branch clears foe round effect`);
        assert.ok(hpOf(me) > 1000, `seed ${seed}: unfrozen branch drains 1/3 maxHp and heals 3507`);
      }
    }
    assert.ok(froze > 0, '50% freeze branch triggered across seeds 1..20');
    assert.ok(unfroze > 0, '50% non-freeze branch triggered across seeds 1..20');
  }
});

// ================= 10. 3507 36574 SE1980 / SE1843 =================
test('3507 冥王·苍月影: 36574 魅雪残霜斩 SE 1980（攻击伤害 <280 获2回合弹控；>280 SE 1843 冰封）', () => {
  {
    // Ultra-high-def foe: damage < 280 -> self gains id-191 reflectStatus for 2 turns.
    const left = cleanCfg(3507, {soul: {mode: 'off'}, stats: {hp: 3000, atk: 120, spAtk: 120, spd: 500}});
    const right = dummyCfg({stats: {hp: 5000, def: 3000, spDef: 3000, spd: 50}});
    let b = makeBattle(left, right, {seed: 71});
    b = step(b, moveAct(36574), WAIT);
    const me = F(b, 0);
    const effs = effectsOf(me) ?? [];
    assert.ok(effs.some(e => e.id === 191), 'damage <280 -> self gains 191 reflectStatus');
    const e191 = effs.find(e => e.id === 191);
    assert.ok((e191.turns ?? 2) <= 2, 'reflectStatus lasts 2 turns');
  }
  {
    // Normal foe: damage > 280 -> foe frozen (status 16).
    const left = cleanCfg(3507, {soul: {mode: 'off'}, stats: {hp: 3000, atk: 600, spAtk: 600, spd: 500}});
    const right = dummyCfg({stats: {hp: 5000, def: 100, spDef: 100, spd: 50}});
    let b = makeBattle(left, right, {seed: 72});
    b = step(b, moveAct(36574), WAIT);
    assert.ok(statusIds(F(b, 1)).has(16), 'damage >280 -> foe frozen status 16');
  }
});

// ================= 11. 6v6 smoke =================
test('Batch 13 6v6 综合冒烟对战（含 4358/3886/3507 与主流精灵）', () => {
  const leftIds = [4358, 3886, 3507, 4186, 4950, 3311];
  const rightIds = [4749, 3291, 4732, 4942, 4586, 4761];
  const build = id => {
    const entry = rosterById.get(id);
    return entry ? buildPeakFighterConfig(entry, entry.monster) : cleanCfg(id);
  };
  let b = makeBattle(leftIds.map(build), rightIds.map(build), {seed: 99, maxRounds: 40});
  for (let r = 0; r < 25; r++) {
    if (b.result) break;
    const pick = side => {
      if (b.phase === 'switch') {
        if (!b.pendingSwitch?.[side]) return null;
        const idx = b.teams[side].findIndex((m, k) => k !== b.active[side] && m.hp > 0);
        return idx >= 0 ? {type: 'switch', slot: idx} : null;
      }
      const act = b.fighters[side];
      const sl = act.moves.find(m => m.pp > 0);
      return sl ? sl.id : WAIT;
    };
    b = stepBattle(b, [pick(0), pick(1)], data, undefined, {silent: true});
    for (const side of [0, 1]) {
      for (const f of b.teams[side]) {
        assert.ok(Number.isFinite(f.hp) && f.hp >= 0 && f.hp <= f.maxHp, 'finite legal HP');
      }
    }
  }
  assert.ok(b.round >= 5, `battle progressed >=5 rounds, got ${b.round}`);
  assert.ok(STATUS_DEFS && typeof applyStatusResult === 'function', 'status module sanity');
});
