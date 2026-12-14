import test from 'node:test';
import assert from 'node:assert/strict';
import {loadData, defaultDataRoot} from '../../data.mjs';
import {
  createBattle,
  stepBattle,
  support,
  effectiveness,
  skillPools,
  parseEffects,
  isSwitchBlocked,
} from '../../engine.mjs';
import {soulOptions} from '../../souls/catalog.mjs';
import {defaultRegularMoveIds} from '../../default-moves.mjs';
import {traitBlocks} from '../../traits/index.mjs';
import {effectiveMaxHpOf} from '../../traits/meta-ops-b10a.mjs';
import {
  bailuoHasGhostMark,
  bailuoAddGhostMark,
  bailuoIgnoresDamageReduce,
  bailuoBlocksFoeKoEffects,
  bailuoIgnoresDamageCap,
  bailuoPercentDamageScale,
  bailuoAfterSkill,
  bailuoOnDamaged,
  isSishaGuilingActive,
  huanyuanExecutorCount,
  huanyuanHasMustHit,
  huanyuanStatBonus,
  huanyuanHasExecImmunityThisTurn,
  keleifudeConstructCount,
  keleifudeHasConstruct,
  keleifudeIsExcited,
  keleifudeGrantConstruct,
  tiantangOptimalOffenseMult,
  tiantangOptimalDefenseMult,
} from '../../traits/meta-ops-b11a.mjs';
import {
  yingzhengSeals,
  yingzhengSetSeals,
  yingzhengBlocksStatus,
  yingzhengCapsFoePriority,
  yingzhengHasJunlinMustHitCrit,
  yingzhengIsSelfSwitchBlocked,
} from '../../traits/meta-ops-b11b.mjs';
import {younasiIsAttackImmune, younasi2254OutgoingMul} from '../../spirits/4717-younasi.mjs';
import {applyHealReduce} from '../../effects/meta-batch11b.mjs';
import {loadReadyRoster} from '../../../rl/roster.mjs';
import {
  BUILD_ARCHETYPES,
  SPARRING_ARCHETYPE_BY_ID,
  ALLOWED_ARCHETYPES_BY_ID,
  FIXED_RESISTANCE_BY_ID,
  buildPeakFighterConfig,
  defaultArchetypeFor,
} from '../../../rl/builds.mjs';

const data = loadData({dataRoot: defaultDataRoot()});
const moveById = new Map(data.moves.map(m => [m.ID, m]));
const monById = new Map(data.monsters.map(m => [m.ID, m]));
const {roster} = loadReadyRoster(data);
const rosterById = new Map(roster.map(r => [r.id, r]));

// Plain learnable moves of 4995 镇世神岳·玄武 (type 37 机械·地面):
const DUMMY_LOW_ATK = 10705;  // Pow 70, Prio +1, no SideEffects
const DUMMY_HIGH_ATK = 11145; // Pow 150, Prio 0, no SideEffects
const DUMMY_STATUS = 20276;   // Cat 4, SE [4] (spAtk +1)
const DUMMY_4995_MOVES = [DUMMY_LOW_ATK, DUMMY_HIGH_ATK, DUMMY_STATUS, rosterById.get(4995).moveIds[0]];

// Plain learnable moves of 4126 乌拉诺斯 (type 5 电):
const URANUS_LOW_ATK = 10006;  // Pow 40 plain attack
const URANUS_HIGH_ATK = 13167; // Pow 100 plain attack
const URANUS_STATUS = 20196;   // Cat 4, SE [4]
const URANUS_PRIO3 = 34594;    // +3 prio attack
const URANUS_MOVES = [URANUS_LOW_ATK, URANUS_HIGH_ATK, URANUS_STATUS, URANUS_PRIO3, 34599];

const WAIT = {type: 'item', item: 'pp'};

function cfgFromRoster(id, extra = {}) {
  return {...structuredClone(rosterById.get(id).config), ...extra};
}

/** Strip equipment / resistance / characteristic for deterministic unit assertions. */
function cleanCfg(id, extra = {}) {
  return {
    ...cfgFromRoster(id),
    equipment: null,
    resistance: null,
    characteristic: null,
    ...extra,
  };
}

/** Generic punching-bag dummy with legal learnset and no soul/equipment/resistance. */
function dummyCfg(monsterId = 4995, extra = {}) {
  let defaultMoves;
  if (monsterId === 4995) {
    defaultMoves = DUMMY_4995_MOVES.slice();
  } else if (monsterId === 4126) {
    defaultMoves = URANUS_MOVES.slice();
  } else if (rosterById.has(monsterId)) {
    defaultMoves = rosterById.get(monsterId).moveIds.slice();
  } else {
    const pools = skillPools(monById.get(monsterId));
    defaultMoves = pools.regular.slice(0, 4);
  }
  return {
    monsterId,
    moveIds: defaultMoves,
    stats: {hp: 2000, atk: 300, def: 350, spAtk: 300, spDef: 350, spd: 200},
    soul: {mode: 'off'},
    equipment: null,
    resistance: null,
    characteristic: null,
    ...extra,
  };
}

function grantStatusImmune(fighter, turns = 4) {
  fighter.effects.push({
    id: 191, kind: 'turn', turns, hits: null, shield: null, bind: 'self',
    spec: {op: 'reflectStatus'}, reflectStatus: true,
  });
}

function grantPlainStatusImmune(fighter, turns = 4) {
  fighter.effects.push({
    id: 48, kind: 'turn', turns, hits: null, shield: null, bind: 'self',
  });
}

function grantDummyTurnEffect(fighter, turns = 3) {
  fighter.effects.push({
    id: 47, kind: 'turn', turns, hits: null, shield: null, bind: 'self',
    spec: {op: 'healTurn', frac: 3},
  });
}

function grantDamageCap(fighter, cap = 250, turns = 3) {
  fighter.effects.push({
    id: 125, kind: 'turn', turns, hits: null, shield: null, bind: 'self',
    spec: {op: 'incoming', kind: 'attack', cap},
  });
}

function grantDamageReduce(fighter, pct = 50, turns = 3) {
  fighter.effects.push({
    id: 408, kind: 'turn', turns, hits: null, shield: null, bind: 'self',
    spec: {op: 'incoming', kind: 'attack', pct},
  });
}

// ============================================================================
// 0. Batch 11 Global Readiness & Fixed Sparring Build / Resistance Validation
// ============================================================================

test('Batch 11: 75/75 READY 校验（7 只精灵魂印 model、核心 5 技全 support.ok、36391 夷灭参数完整解析）', () => {
  assert.equal(roster.length, 75, `expected 75 READY monsters in meta-top20, got ${roster.length}`);

  const expected = [
    [4444, 'effectIcon:2085', [38382, 29345, 29346, 38383, 38384], '限2', 'sparring', 0],
    [4258, 'effectIcon:2139', [35189, 27680, 27681, 35287, 38515], '限2', 'sparring', 1],
    [4644, 'effectIcon:1845', [37354, 28725, 28726, 37357, 37358], '限3', 'sparring', 0],
    [4921, 'effectIcon:2117', [38450, 29390, 29391, 38451, 38452], '限3', 'sparring', 0],
    [4468, 'effectIcon:1678', [36386, 28211, 28212, 36391, 36392], '限3', 'sparring', 0],
    [4717, 'effectIcon:1919', [37749, 28941, 37751, 28942, 37752], '限3', 'sparring', 0],
    [4163, 'effectIcon:1690', [34774, 27437, 27438, 34778, 34779], '限3', 'sparring', 1],
  ];

  for (const [id, soulId, expectedMoves, expectedLimit, _expectedRole, expectedAdv] of expected) {
    const entry = rosterById.get(id);
    assert.ok(entry, `roster missing ${id}`);
    assert.equal(entry.soulId, soulId, `${id} soulId mismatch`);
    assert.equal(entry.limit, expectedLimit, `${id} limit mismatch`);
    assert.ok(entry.role === 'core' || entry.role === 'sparring', `${id} invalid role: ${entry.role}`);
    assert.equal(entry.config.isAdv, expectedAdv, `${id} isAdv mismatch`);
    assert.deepEqual(entry.moveIds, expectedMoves, `${id} moveIds mismatch`);
    assert.deepEqual(defaultRegularMoveIds(monById.get(id), data), expectedMoves.slice(0, 4), `${id} default 4 moves mismatch`);

    const soul = soulOptions(data, id).find(s => s.id === soulId);
    assert.ok(soul && soul.support === 'model', `${id} soul must compile as model, got ${soul?.support}`);
    for (const mid of expectedMoves) {
      const mv = moveById.get(mid);
      assert.ok(mv, `missing move ${mid}`);
      const sup = support(mv, data);
      assert.equal(sup.ok, true, `move ${mid} (${mv.Name}) failed support: ${sup.reason}`);
    }
  }

  // 36391 夷灭 full parameter parsing verification
  const parsed36391 = parseEffects(moveById.get(36391));
  assert.deepEqual(parsed36391, [
    {id: 881, args: []},
    {id: 1904, args: []},
    {id: 1905, args: [3, 37]},
    {id: 1874, args: []},
    {id: 1767, args: []},
  ], '36391 夷灭 must parse all 5 SideEffects with exact args');
});

test('Batch 11: 固定陪练配置校验（7 只均为圣战 α 刻印无新增专属刻印；4921 正确配置 tertiary=害怕 三号位抗性）', () => {
  const STANDARD_ALPHA_MINTMARKS = new Set([
    'feng_alpha', 'dian_alpha', 'wu_alpha', 'jue_alpha', 'wuxian_alpha', 'zhen_alpha', 'jie_alpha', 'yuan_alpha', 'hong_alpha',
  ]);
  const specs = [
    {id: 4444, arch: 'atk_hp_hp',          prim: 8, sec: 7, ter: null, isAdv: 0, mms: ['yuan_alpha', 'yuan_alpha', 'yuan_alpha']},
    {id: 4258, arch: 'atk_spd',            prim: 8, sec: 6, ter: null, isAdv: 1, mms: ['jue_alpha', 'jue_alpha', 'jue_alpha']},
    {id: 4644, arch: 'atk_hp_hp',          prim: 5, sec: 6, ter: null, isAdv: 0, mms: ['yuan_alpha', 'yuan_alpha', 'yuan_alpha']},
    {id: 4921, arch: 'atk_hp_hp',          prim: 8, sec: 6, ter: 7,    isAdv: 0, mms: ['yuan_alpha', 'yuan_alpha', 'yuan_alpha']}, // 睡眠(8)/疲惫(6)/害怕(7)
    {id: 4468, arch: 'atk_spd',            prim: 8, sec: 7, ter: null, isAdv: 0, mms: ['jue_alpha', 'jue_alpha', 'jue_alpha']},
    {id: 4717, arch: 'atk_hp_hp',          prim: 8, sec: 7, ter: null, isAdv: 0, mms: ['hong_alpha', 'hong_alpha', 'hong_alpha']},
    {id: 4163, arch: 'bulk',               prim: 8, sec: 7, ter: null, isAdv: 1, mms: ['yuan_alpha', 'yuan_alpha', 'yuan_alpha']},
  ];

  for (const sp of specs) {
    const entry = rosterById.get(sp.id);
    assert.equal(SPARRING_ARCHETYPE_BY_ID[sp.id], sp.arch, `${sp.id} SPARRING_ARCHETYPE_BY_ID mismatch`);
    assert.deepEqual(ALLOWED_ARCHETYPES_BY_ID[sp.id], [sp.arch], `${sp.id} ALLOWED_ARCHETYPES_BY_ID mismatch`);
    assert.equal(defaultArchetypeFor(sp.id), sp.arch, `${sp.id} defaultArchetypeFor mismatch`);

    const isPhys = (entry.monster.Atk ?? 0) >= (entry.monster.SpAtk ?? 0);
    const resolvedArch = BUILD_ARCHETYPES[sp.arch].resolve(isPhys);
    assert.equal(resolvedArch.mintmarkIds.length, 3, `${sp.id} must have 3 mintmarks`);
    if (sp.mms) assert.deepEqual(resolvedArch.mintmarkIds, sp.mms, `${sp.id} mintmarkIds mismatch`);
    for (const mmId of resolvedArch.mintmarkIds) {
      assert.ok(mmId.endsWith('_alpha') && STANDARD_ALPHA_MINTMARKS.has(mmId),
        `${sp.id} mintmark ${mmId} must be standard Saint War α (no new exclusive mintmark)`);
    }

    const fixedRes = FIXED_RESISTANCE_BY_ID[sp.id];
    assert.ok(fixedRes, `${sp.id} missing FIXED_RESISTANCE_BY_ID`);
    const cfg = buildPeakFighterConfig(entry, entry.monster);
    const fallbackCfg = buildPeakFighterConfig(entry, entry.monster, {archetype: 'hp_spd'});
    assert.deepEqual(fallbackCfg.stats, cfg.stats, `${sp.id} disallowed archetype must fall back to ${sp.arch}`);
    assert.equal(cfg.isAdv, sp.isAdv, `${sp.id} isAdv mismatch`);
    assert.equal(cfg.resistance.fixedPct, 35);
    assert.equal(cfg.resistance.percentPct, 35);
    assert.equal(cfg.resistance.critPct, 35);
    assert.equal(cfg.resistance.primary, sp.prim);
    assert.equal(cfg.resistance.primaryPct, 55);
    assert.equal(cfg.resistance.secondary, sp.sec);
    assert.equal(cfg.resistance.secondaryPct, 18);

    if (sp.id === 4921) {
      assert.equal(fixedRes.tertiary, '害怕', '4921 FIXED_RESISTANCE_BY_ID.tertiary must be 害怕');
      assert.equal(cfg.resistance.tertiary, 7, '4921 built config resistance.tertiary must be 7 (害怕)');
    }
  }
});

// ============================================================================
// 1. #4444 百罗鬼帝 (effectIcon:2085)
// ============================================================================

test('4444 百罗鬼帝: 登场对手附属异常转4回合诅咒 + 诅咒穿透（无视减伤 + 禁被击败效果）', () => {
  const lead = dummyCfg(4995, {stats: {hp: 1500, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 200}});
  const bailuo = cleanCfg(4444, {stats: {hp: 1500, atk: 600, def: 400, spAtk: 200, spDef: 400, spd: 500}});
  // Foe 3613 芳馨·茉蕊儿 (has onDefeated soul effect when KO'd); also verify damage-reduce bypass
  const moruier = cleanCfg(3613, {stats: {hp: 2000, atk: 200, def: 300, spAtk: 200, spDef: 300, spd: 100}});
  const moruierBench = dummyCfg(4995, {stats: {hp: 1500, atk: 200, def: 300, spAtk: 200, spDef: 300, spd: 100}});

  let st = createBattle({
    seed: 1101,
    mode: 'experimental',
    teams: [[lead, bailuo], [moruier, moruierBench]],
  }, data);

  // Give foe a tab-2 affiliated status (中毒 id=1) before switching Bailuo in
  st.fighters[1].statuses.push({id: 1, turns: 3});
  st = stepBattle(st, [{type: 'switch', slot: 1}, WAIT], data);

  assert.equal(st.fighters[0].monsterId, 4444);
  assert.equal(st.fighters[1].statuses.some(s => s.id === 1), false, 'affiliated status 中毒 must be converted');
  const curse = st.fighters[1].statuses.find(s => s.id === 21);
  assert.ok(curse && curse.turns === 3, `4-turn 诅咒(21) applied on entry ticks 4->3 at round end, got ${JSON.stringify(curse)}`);
  assert.ok(st.events.some(e => e.text?.includes('陷入诅咒（剩余 4 回合）')), 'event log must show 4-turn 诅咒 applied on entry');
  assert.equal(bailuoIgnoresDamageReduce(st.fighters[0]), true, '诅咒穿透 must enable ignoresDamageReduce');
  assert.equal(bailuoBlocksFoeKoEffects(st.fighters[0]), true, '诅咒穿透 must enable blocksFoeKoEffects');

  // Verify ignoresDamageReduce in actual attack damage pipeline: 50% reduce on foe vs no reduce should deal same damage
  const foePlain = dummyCfg(4995, {stats: {hp: 3000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 100}});
  let stNoRed = createBattle({seed: 1102, mode: 'experimental', teams: [[lead, bailuo], [foePlain]]}, data);
  let stWithRed = createBattle({seed: 1102, mode: 'experimental', teams: [[lead, bailuo], [foePlain]]}, data);
  stNoRed.fighters[1].statuses.push({id: 1, turns: 3});
  stWithRed.fighters[1].statuses.push({id: 1, turns: 3});
  stNoRed = stepBattle(stNoRed, [{type: 'switch', slot: 1}, WAIT], data);
  stWithRed = stepBattle(stWithRed, [{type: 'switch', slot: 1}, WAIT], data);
  grantDamageReduce(stWithRed.fighters[1], 50, 3);
  stNoRed = stepBattle(stNoRed, [38383, WAIT], data);
  stWithRed = stepBattle(stWithRed, [38383, WAIT], data);
  assert.ok(stWithRed.fighters[0]._thisRoundAttackDmgDealt > 0);
  assert.equal(
    stWithRed.fighters[0]._thisRoundAttackDmgDealt,
    stNoRed.fighters[0]._thisRoundAttackDmgDealt,
    '诅咒穿透 must completely ignore opponent 50% damage reduction',
  );

  // Verify blocksFoeKoEffects: KO'ing 4421 赵云 (has zhaoyunOnDefeated) while bailuoCursePierce is active suppresses foe onKo
  let stKo = createBattle({
    seed: 1103,
    mode: 'experimental',
    teams: [[lead, bailuo], [cleanCfg(4421, {stats: {hp: 100, atk: 200, def: 100, spAtk: 200, spDef: 100, spd: 100}}), moruierBench]],
  }, data);
  stKo.fighters[1].statuses.push({id: 1, turns: 3});
  stKo = stepBattle(stKo, [{type: 'switch', slot: 1}, WAIT], data);
  stKo.fighters[1].hp = 10;
  const evBefore = stKo.events.length;
  stKo = stepBattle(stKo, [38383, WAIT], data);
  assert.equal(stKo.fighters[1].hp, 0, '4421 must be KO’d');
  assert.equal(bailuoBlocksFoeKoEffects(stKo.fighters[0]), true);
  assert.ok(stKo.events.slice(evBefore).some(e => e.text?.includes('无法触发被击败类效果')),
    '诅咒穿透 must suppress foe onKo effects');
});

test('4444 百罗鬼帝: 登场无异常按第五技能 PP 差增减鬼祰', () => {
  const lead = dummyCfg(4995, {stats: {hp: 1500, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 200}});
  const bailuo = cleanCfg(4444, {stats: {hp: 1500, atk: 400, def: 400, spAtk: 200, spDef: 400, spd: 400}});
  // Foe with a 5th move (4126 乌拉诺斯 has fifth move 34599 with MaxPP 5)
  const foe = dummyCfg(4126, {stats: {hp: 2000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 100}});

  // Case A: self fifth PP (4) > foe fifth PP (2) -> gain 2 ghost marks
  let stGain = createBattle({seed: 1111, mode: 'experimental', teams: [[lead, bailuo], [foe]]}, data);
  const foeFifthA = stGain.fighters[1].moves.find(m => m.fifth);
  assert.ok(foeFifthA, 'foe must carry fifth move');
  foeFifthA.pp = 2; // diff = 4 - 2 = +2
  stGain = stepBattle(stGain, [{type: 'switch', slot: 1}, WAIT], data);
  const marksA = ['chi', 'mei', 'wang', 'liang'].filter(k => bailuoHasGhostMark(stGain.fighters[0], k, stGain));
  assert.equal(marksA.length, 2, `diff +2 must grant 2 ghost marks, got ${marksA.length}`);

  // Case B: self fifth PP (1) < foe fifth PP (4) -> lose 3 ghost marks from pre-held 4
  let stLose = createBattle({seed: 1112, mode: 'experimental', teams: [[lead, bailuo], [foe]]}, data);
  const bailuoBench = stLose.teams[0][1];
  for (const k of ['chi', 'mei', 'wang', 'liang']) bailuoAddGhostMark(bailuoBench, k, {round: 1});
  bailuoBench.moves.find(m => m.fifth).pp = 1;
  stLose.fighters[1].moves.find(m => m.fifth).pp = 4; // diff = 1 - 4 = -3
  stLose = stepBattle(stLose, [{type: 'switch', slot: 1}, WAIT], data);
  const marksB = ['chi', 'mei', 'wang', 'liang'].filter(k => bailuoHasGhostMark(stLose.fighters[0], k, stLose));
  assert.equal(marksB.length, 1, `diff -3 from 4 marks must leave 1 mark, got ${marksB.length}`);
});

test('4444 百罗鬼帝: 攻技伤害 201–299 区间双触发 魑+魅 / 魍+魉（200 仅<300，300 仅>200）', () => {
  const mkSelf = () => ({monsterId: 4444, hp: 1000, maxHp: 1000, traitState: {}});
  const atkMove = {Category: 1};

  // Outgoing (afterSkill): <300 -> wang, >200 -> liang
  for (const [dmg, expectWang, expectLiang] of [
    [200, true,  false],
    [201, true,  true],
    [299, true,  true],
    [300, false, true],
  ]) {
    const s = mkSelf();
    const state = {round: 2, boss: 0};
    bailuoAfterSkill({self: s, move: atkMove, dealt: dmg, state});
    assert.equal(bailuoHasGhostMark(s, 'wang', state), expectWang, `outgoing dmg=${dmg} wang`);
    assert.equal(bailuoHasGhostMark(s, 'liang', state), expectLiang, `outgoing dmg=${dmg} liang`);
  }

  // Incoming (onDamaged): <300 -> chi, >200 -> mei
  for (const [dmg, expectChi, expectMei] of [
    [200, true,  false],
    [201, true,  true],
    [299, true,  true],
    [300, false, true],
  ]) {
    const s = mkSelf();
    const state = {round: 2, boss: 0};
    bailuoOnDamaged({self: s, move: atkMove, dealt: dmg, state});
    assert.equal(bailuoHasGhostMark(s, 'chi', state), expectChi, `incoming dmg=${dmg} chi`);
    assert.equal(bailuoHasGhostMark(s, 'mei', state), expectMei, `incoming dmg=${dmg} mei`);
  }
});

test('4444 百罗鬼帝: 鬼祰·魑(攻伤×2) / 魅(抵挡攻击) / 魍(对手粉伤×1.25) / 魉(无视锁伤)', () => {
  const bailuo = cleanCfg(4444, {stats: {hp: 1500, atk: 500, def: 400, spAtk: 200, spDef: 400, spd: 400}});
  const foe = dummyCfg(4995, {stats: {hp: 3000, atk: 400, def: 400, spAtk: 200, spDef: 400, spd: 200}});

  // 1. 魑: outgoing attack damage ×2
  let stBase = createBattle({seed: 1121, mode: 'experimental', fighters: [bailuo, foe]}, data);
  let stChi = createBattle({seed: 1121, mode: 'experimental', fighters: [bailuo, foe]}, data);
  stBase.fighters[0].traitState.bailuoMarks = {};
  stChi.fighters[0].traitState.bailuoMarks = {};
  bailuoAddGhostMark(stChi.fighters[0], 'chi', {round: 1});
  stBase = stepBattle(stBase, [38383, WAIT], data);
  stChi = stepBattle(stChi, [38383, WAIT], data);
  const baseDmg = stBase.fighters[0]._thisRoundAttackDmgDealt;
  const chiDmg = stChi.fighters[0]._thisRoundAttackDmgDealt;
  assert.ok(baseDmg > 0 && chiDmg >= Math.floor(baseDmg * 1.9), `魑 must double outgoing dmg (${baseDmg} -> ${chiDmg})`);

  // 2. 魅: blocks opponent attack red damage
  let stMei = createBattle({seed: 1122, mode: 'experimental', fighters: [bailuo, foe]}, data);
  stMei.fighters[0].traitState.bailuoMarks = {};
  bailuoAddGhostMark(stMei.fighters[0], 'mei', {round: 1});
  const hpBeforeMei = stMei.fighters[0].hp;
  stMei = stepBattle(stMei, [WAIT, DUMMY_HIGH_ATK], data);
  assert.equal(stMei.fighters[1]._thisRoundAttackDmgDealt, 0, '魅 must block opponent attack red damage');
  assert.equal(stMei.fighters[0].hp, hpBeforeMei, 'Bailuo HP must be untouched when 魅 blocks attack');

  // 3. 魍: scales opponent's percent damage taken ×1.25
  let stWang = createBattle({seed: 1123, mode: 'experimental', fighters: [bailuo, foe]}, data);
  stWang.fighters[0].traitState.bailuoMarks = {};
  assert.equal(bailuoPercentDamageScale(stWang.fighters[1], stWang.fighters[0], stWang), 1);
  bailuoAddGhostMark(stWang.fighters[0], 'wang', {round: 1});
  assert.equal(bailuoPercentDamageScale(stWang.fighters[1], stWang.fighters[0], {round: 1}), 1.25);

  // 4. 魉: ignores damage cap (250 cap bypassed)
  let stNoLiang = createBattle({seed: 1124, mode: 'experimental', fighters: [bailuo, foe]}, data);
  let stLiang = createBattle({seed: 1124, mode: 'experimental', fighters: [bailuo, foe]}, data);
  stNoLiang.fighters[0].traitState.bailuoMarks = {};
  stLiang.fighters[0].traitState.bailuoMarks = {};
  grantDamageCap(stNoLiang.fighters[1], 250, 3);
  grantDamageCap(stLiang.fighters[1], 250, 3);
  bailuoAddGhostMark(stLiang.fighters[0], 'liang', {round: 1});
  assert.equal(bailuoIgnoresDamageCap(stLiang.fighters[0], {round: 1}), true);
  stNoLiang = stepBattle(stNoLiang, [38383, WAIT], data);
  stLiang = stepBattle(stLiang, [38383, WAIT], data);
  assert.equal(stNoLiang.fighters[0]._thisRoundAttackDmgDealt, 250, 'without 魉, damage must be capped at 250');
  assert.ok(stLiang.fighters[0]._thisRoundAttackDmgDealt > 250,
    `with 魉, damage must ignore 250 cap (got ${stLiang.fighters[0]._thisRoundAttackDmgDealt})`);
});

test('4444 百罗鬼帝: 第五技能 38384（2469 耗4鬼祰开四杀鬼囹 / 2472 固伤未受伤害×4叠加 / 726 对手先手攻无效 / 1843 >250害怕）', () => {
  const bailuo = cleanCfg(4444, {stats: {hp: 1600, atk: 550, def: 400, spAtk: 200, spDef: 400, spd: 500}});
  const foe1 = dummyCfg(4995, {stats: {hp: 4000, atk: 300, def: 300, spAtk: 200, spDef: 300, spd: 100}});
  const foe2 = dummyCfg(4995, {stats: {hp: 4000, atk: 300, def: 300, spAtk: 200, spDef: 300, spd: 100}});
  const ally2 = dummyCfg(4995, {stats: {hp: 1500, atk: 200, def: 300, spAtk: 200, spDef: 300, spd: 100}});

  // 1. 2469 consumes 4 marks -> full HP + +4 PP + 4-turn 四杀鬼囹 (blocks switch, status, heal, hit effects)
  let st = createBattle({
    seed: 1131,
    mode: 'experimental',
    teams: [[bailuo, ally2], [foe1, foe2]],
  }, data);
  st.fighters[0].hp = 400;
  for (const m of st.fighters[0].moves) m.pp = 1;
  st.fighters[0].moves.find(m => m.fifth).pp = 4;
  for (const k of ['chi', 'mei', 'wang', 'liang']) bailuoAddGhostMark(st.fighters[0], k, {round: 1});
  st = stepBattle(st, [38384, WAIT], data);

  assert.equal(st.fighters[0].hp, 1600, '2469 consuming 4 marks must heal 4/4 maxHp to full');
  assert.equal(st.fighters[0].moves[0].pp, 4, '2469 consuming 4 marks must restore +4 PP (clamped to MaxPP 4)');
  assert.equal(isSishaGuilingActive(st), true, '2469 consuming 4 marks must activate 四杀鬼囹');
  assert.equal(isSwitchBlocked(st.fighters[0], st), true, '四杀鬼囹 must block side 0 switching');
  assert.equal(isSwitchBlocked(st.fighters[1], st), true, '四杀鬼囹 must block side 1 switching');
  assert.equal(traitBlocks(st.fighters[0], st.fighters[1], st, 'status', 7), true, '四杀鬼囹 must block status on side 0');
  assert.equal(traitBlocks(st.fighters[1], st.fighters[0], st, 'status', 7), true, '四杀鬼囹 must block status on side 1');

  // Verify 四杀鬼囹 blocks skill hit effects & healing on next turn (foe uses DUMMY_STATUS SE[4] spAtk+1 -> blocked!)
  st.fighters[1].stages.spAtk = 0;
  st = stepBattle(st, [WAIT, DUMMY_STATUS], data);
  assert.equal(st.fighters[1].stages.spAtk, 0, '四杀鬼囹 must disable skill hit effects');

  // Tick remaining turns until 四杀鬼囹 expires
  st = stepBattle(st, [WAIT, WAIT], data);
  st = stepBattle(st, [WAIT, WAIT], data);
  st = stepBattle(st, [WAIT, WAIT], data);
  assert.equal(isSishaGuilingActive(st), false, '四杀鬼囹 must expire after 4 turns');

  // 2. 726: next 2 turns, if foe moves first with an attack move, it is nullified!
  const slowBailuo = cleanCfg(4444, {stats: {hp: 1600, atk: 500, def: 400, spAtk: 200, spDef: 400, spd: 100}});
  const fastFoe = dummyCfg(4126, {stats: {hp: 4000, atk: 400, def: 300, spAtk: 400, spDef: 300, spd: 600}});
  let st726 = createBattle({seed: 1132, mode: 'experimental', fighters: [slowBailuo, fastFoe]}, data);
  st726.fighters[0].traitState.bailuoMarks = {};
  grantPlainStatusImmune(st726.fighters[1], 4); // prevent Fear from 1843 so foe can attack on round 2
  // Round 1: Bailuo uses 38384 (Prio +1) while foe waits -> arms 726 (delay: 1, turns: 2)
  st726 = stepBattle(st726, [38384, WAIT], data);
  assert.ok(st726.fighters[0].effects.some(e => e.id === 726 && e.spec?.op === 'nullFoeFirstAttack'));
  // Round 2: fastFoe uses URANUS_PRIO3 (+3) -> moves FIRST with attack -> nullified by 726!
  const hpBefore726 = st726.fighters[0].hp;
  const ev726Start = st726.events.length;
  st726 = stepBattle(st726, [29345, URANUS_PRIO3], data);
  assert.equal(st726.fighters[1]._thisRoundAttackDmgDealt, 0, '726 must nullify foe first-mover attack');
  assert.equal(st726.fighters[0].hp, hpBefore726, 'Bailuo must take 0 damage when 726 nullifies foe attack');
  assert.ok(st726.events.slice(ev726Start).some(e => e.text?.includes('先手攻封')));

  // 3. 1843: damage > 250 -> 100% Fear (id=7); damage <= 250 -> no Fear
  let stFear = createBattle({seed: 1133, mode: 'experimental', fighters: [bailuo, foe1]}, data);
  stFear.fighters[0].traitState.bailuoMarks = {};
  stFear = stepBattle(stFear, [38384, WAIT], data);
  assert.ok(stFear.fighters[0]._thisRoundAttackDmgDealt > 250);
  assert.ok(stFear.fighters[1].statuses.some(s => s.id === 7), '1843 must inflict Fear(7) when dealt > 250');

  let stNoFear = createBattle({seed: 1134, mode: 'experimental', fighters: [bailuo, foe1]}, data);
  stNoFear.fighters[0].traitState.bailuoMarks = {};
  grantDamageCap(stNoFear.fighters[1], 250, 3);
  stNoFear = stepBattle(stNoFear, [38384, WAIT], data);
  assert.equal(stNoFear.fighters[0]._thisRoundAttackDmgDealt, 250);
  assert.equal(stNoFear.fighters[1].statuses.some(s => s.id === 7), false, '1843 must NOT inflict Fear when dealt <= 250');

  // 4. 2472: 4 * 4^misses scaling when a target takes 0 fixed damage (e.g. foe has immunePink)
  let st2472 = createBattle({seed: 1135, mode: 'experimental', teams: [[bailuo], [foe1, foe2]]}, data);
  st2472.fighters[0].traitState.bailuoMarks = {};
  // Give foe1 pink immunity so 1st cast misses foe1 (+1 miss) and deals 4 to bench foe2!
  st2472.fighters[1].effects.push({
    id: 9901, kind: 'turn', turns: 1, hits: null, shield: null, bind: 'self',
    spec: {op: 'incoming', kind: 'pink', immuneAll: true},
  });
  st2472 = stepBattle(st2472, [38384, WAIT], data);
  assert.equal(st2472.teams[1][1].hp, 4000 - 4, 'first 2472 must deal 4 fixed dmg to bench foe');
  assert.equal(st2472.fighters[0].traitState.bailuo2472Misses, 1, '1 miss must be recorded');
  // Second cast (pink immunity expired): next fixed dmg = 4 * 4^1 = 16!
  const benchHpBefore2 = st2472.teams[1][1].hp;
  st2472 = stepBattle(st2472, [38384, WAIT], data);
  assert.equal(benchHpBefore2 - st2472.teams[1][1].hp, 16, 'second 2472 after 1 miss must deal 4 * 4^1 = 16 fixed dmg');
});

test('4444 百罗鬼帝: 核心技能 2473(阵亡补鬼祰) / 800(对手属技锁伤250) / 2367(双异常+2/解敌锁切/解己全队回1/4) / 2470/2471/2377', () => {
  const bailuo = cleanCfg(4444, {stats: {hp: 1600, atk: 450, def: 400, spAtk: 200, spDef: 400, spd: 500}});
  const deadAlly1 = dummyCfg(4995, {stats: {hp: 1000, atk: 200, def: 300, spAtk: 200, spDef: 300, spd: 100}});
  const deadAlly2 = dummyCfg(4995, {stats: {hp: 1000, atk: 200, def: 300, spAtk: 200, spDef: 300, spd: 100}});
  const aliveAlly = dummyCfg(4995, {stats: {hp: 1200, atk: 200, def: 300, spAtk: 200, spDef: 300, spd: 100}});
  const foe = dummyCfg(4995, {stats: {hp: 4000, atk: 800, def: 300, spAtk: 200, spDef: 300, spd: 100}});

  // 1. 2473 (38382 尸走魂嚎): 2 dead allies -> gain 2 missing ghost marks (once per entry)
  let st2473 = createBattle({
    seed: 1141,
    mode: 'experimental',
    teams: [[bailuo, deadAlly1, deadAlly2], [foe]],
  }, data);
  st2473.fighters[0].traitState.bailuoMarks = {};
  st2473.teams[0][1].hp = 0;
  st2473.teams[0][2].hp = 0;
  // Cap damage to 200 so bailuoAfterSkill grants only 1 mark (wang), leaving 2473 to add 2 more (total 3)
  grantDamageCap(st2473.fighters[1], 200, 3);
  st2473 = stepBattle(st2473, [38382, WAIT], data);
  assert.equal(st2473.fighters[0].traitState.bailuo2473Used, true, '2473 must mark bailuo2473Used');
  const markCount2473 = ['chi', 'mei', 'wang', 'liang'].filter(k => bailuoHasGhostMark(st2473.fighters[0], k, st2473)).length;
  assert.ok(markCount2473 >= 2, `2473 with 2 dead allies must add 2 marks, got ${markCount2473}`);

  // 2. 800 (29345 冥灾鬼烙): foe uses status move -> next 2 turns foe damage capped at 250 (attack move must NOT trigger!)
  // Give foe higher speed so Bailuo moves second on Round 1 (avoiding 1284 first-mover blockStatus on 29345)
  const fastFoe800 = dummyCfg(4995, {stats: {hp: 4000, atk: 800, def: 300, spAtk: 200, spDef: 300, spd: 700}});
  let st800 = createBattle({seed: 1142, mode: 'experimental', fighters: [bailuo, fastFoe800]}, data);
  st800.fighters[0].traitState.bailuoMarks = {};
  // Round 1: foe attacks first, then Bailuo casts 29345 (arms 800)
  st800 = stepBattle(st800, [29345, DUMMY_HIGH_ATK], data);
  assert.equal(st800.fighters[1].effects.some(e => e.spec?.op === 'foeAtkCap'), false, '800 must NOT trigger on foe attack move');
  // Round 2: foe attacks while 800 is active -> attack move STILL must NOT trigger 800!
  st800.fighters[0].traitState.bailuoMarks = {};
  st800 = stepBattle(st800, [WAIT, DUMMY_HIGH_ATK], data);
  assert.equal(st800.fighters[1].effects.some(e => e.spec?.op === 'foeAtkCap'), false, '800 must NOT trigger on foe attack move even when active');
  // Round 3: foe uses DUMMY_STATUS -> triggers 800!
  st800 = stepBattle(st800, [WAIT, DUMMY_STATUS], data);
  assert.ok(st800.fighters[1].effects.some(e => e.spec?.op === 'foeAtkCap' && e.spec.cap === 250), '800 must arm 250 cap on foe status move');
  // Round 4: foe attacks with high atk (800) -> capped at 250! (top up PP since 29345 SE 1655 drains foe PP)
  st800.fighters[0].traitState.bailuoMarks = {};
  st800.fighters[1].moves[1].pp = 5;
  st800 = stepBattle(st800, [WAIT, DUMMY_HIGH_ATK], data);
  assert.ok(st800.fighters[1]._thisRoundAttackDmgDealt <= 250 && st800.fighters[1]._thisRoundAttackDmgDealt > 0,
    `800 must cap foe damage at 250, got ${st800.fighters[1]._thisRoundAttackDmgDealt}`);

  // 3. 2367 (29346 血海行傀): both sides have status -> all stats +2, clear foe status + 2-turn switchBlock, clear self status + heal alive team 1/4
  let st2367 = createBattle({
    seed: 1143,
    mode: 'experimental',
    teams: [[bailuo, aliveAlly], [foe]],
  }, data);
  st2367.fighters[0].hp = 800;
  st2367.teams[0][1].hp = 600;
  st2367.fighters[0].statuses.push({id: 1, turns: 3}); // 中毒
  st2367.fighters[1].statuses.push({id: 3, turns: 3}); // 烧伤
  st2367 = stepBattle(st2367, [29346, WAIT], data);
  assert.equal(st2367.fighters[0].stages.atk, 2, '2367 with both sides having status must double to +2');
  assert.equal(st2367.fighters[0].statuses.length, 0, '2367 must clear self status');
  assert.equal(st2367.fighters[1].statuses.length, 0, '2367 must clear foe status');
  assert.equal(isSwitchBlocked(st2367.fighters[1], st2367), true, '2367 must apply switchBlock to foe');
  assert.ok(st2367.events.some(e => e.text?.includes('为己方 2 只存活精灵恢复最大体力的 1/4')), '2367 must heal alive team 1/4 maxHp');
  assert.ok(st2367.fighters[0].hp >= 800 + 400, '2367 must heal self at least 1/4 maxHp (400)');
  assert.equal(st2367.teams[0][1].hp, 600 + 300, '2367 must heal alive bench ally 1/4 maxHp (300)');

  // 4. 2470 / 2471 / 2377 (38383 蔑天行·残虐)
  // 4a. 2470 clears self statDown if present; otherwise clears foe statUp
  let st2470a = createBattle({seed: 1144, mode: 'experimental', fighters: [bailuo, foe]}, data);
  st2470a.fighters[0].stages.atk = -2;
  st2470a.fighters[1].stages.spAtk = 3;
  st2470a.fighters[1].stages.spDef = 3;
  st2470a = stepBattle(st2470a, [38383, WAIT], data);
  assert.equal(st2470a.fighters[0].stages.atk, 0, '2470 must clear self statDown when self has statDown');
  assert.ok(st2470a.fighters[1].stages.spAtk > 0 && st2470a.fighters[1].stages.spDef > 0,
    '2470 must NOT clear foe statUp when self had statDown');

  let st2470b = createBattle({seed: 1145, mode: 'experimental', fighters: [bailuo, foe]}, data);
  st2470b.fighters[1].stages.spAtk = 3;
  st2470b.fighters[1].stages.spDef = 3;
  st2470b = stepBattle(st2470b, [38383, WAIT], data);
  assert.equal(st2470b.fighters[1].stages.spAtk, 0, '2470 must clear foe statUp (spAtk) when self has no statDown');
  assert.equal(st2470b.fighters[1].stages.spDef, 0, '2470 must clear foe statUp (spDef) when self has no statDown');

  // 4b. 2471 inflicts 臣服(28); if blocked by status immunity, clears foe turn effect + grants self 狂暴(36)
  let st2471a = createBattle({seed: 1146, mode: 'experimental', fighters: [bailuo, foe]}, data);
  st2471a = stepBattle(st2471a, [38383, WAIT], data);
  assert.ok(st2471a.fighters[1].statuses.some(s => s.id === 28), '2471 must inflict 臣服(28)');

  let st2471b = createBattle({seed: 1147, mode: 'experimental', fighters: [bailuo, foe]}, data);
  grantPlainStatusImmune(st2471b.fighters[1], 4);
  grantDummyTurnEffect(st2471b.fighters[1], 3);
  st2471b = stepBattle(st2471b, [38383, WAIT], data);
  assert.equal(st2471b.fighters[1].effects.some(e => e.id === 47), false, '2471 fallback must clear foe turn effect');
  assert.ok(st2471b.fighters[0].statuses.some(s => s.id === 36), '2471 fallback must grant self 狂暴(36)');

  // 4c. 2377: +30 power per foe stat < 0
  let stBase2377 = createBattle({seed: 1148, mode: 'experimental', fighters: [bailuo, foe]}, data);
  let stBoost2377 = createBattle({seed: 1148, mode: 'experimental', fighters: [bailuo, foe]}, data);
  stBase2377.fighters[0].traitState.bailuoMarks = {};
  stBoost2377.fighters[0].traitState.bailuoMarks = {};
  // Drop foe spAtk & spd (not def!) so pure power boost (+60 power: 150 -> 210) is isolated
  stBoost2377.fighters[1].stages.spAtk = -1;
  stBoost2377.fighters[1].stages.spd = -1;
  stBase2377 = stepBattle(stBase2377, [38383, WAIT], data);
  stBoost2377 = stepBattle(stBoost2377, [38383, WAIT], data);
  assert.ok(
    stBoost2377.fighters[0]._thisRoundAttackDmgDealt > stBase2377.fighters[0]._thisRoundAttackDmgDealt * 1.3,
    `2377 must boost power +60 for 2 lowered stats (${stBase2377.fighters[0]._thisRoundAttackDmgDealt} -> ${stBoost2377.fighters[0]._thisRoundAttackDmgDealt})`,
  );
});

// ============================================================================
// 2. #4258 环·源 觉醒 (effectIcon:2139)
// ============================================================================

test('4258 环·源 觉醒: 开局5架执行者 + 攻技必中 + 能力值+40', () => {
  const hy = cleanCfg(4258, {stats: {hp: 1500, atk: 200, def: 400, spAtk: 500, spDef: 400, spd: 500}});
  const foe = dummyCfg(4995, {stats: {hp: 3000, atk: 300, def: 400, spAtk: 300, spDef: 400, spd: 200}});

  let st = createBattle({seed: 1201, mode: 'experimental', fighters: [hy, foe]}, data);
  assert.equal(huanyuanExecutorCount(st, 0), 5, 'must summon 5 executors on battle start');
  assert.equal(huanyuanHasMustHit(st.fighters[0], st), true, 'must have must-hit while executors > 0');
  assert.equal(huanyuanStatBonus(st.fighters[0], st), 40, '5 executors must grant +40 stat bonus (5 * 8)');

  // Verify must-hit penetrates 100% evasion aura on non-MustHit attack 35189 核心崩坏 (MustHit: 0)
  st.fighters[1].effects.push({
    id: 426, kind: 'turn', turns: 3, hits: null, shield: null, bind: 'self',
    spec: {op: 'evade', dodge: 100},
  });
  st = stepBattle(st, [35189, WAIT], data);
  assert.ok(st.fighters[0]._thisRoundAttackDmgDealt > 0, '35189 must hit through 100% dodge via executor must-hit');
});

test('4258 环·源 觉醒: >1架回合初偷取对手伤害免疫(谱尼/尤纳斯/护盾)1回合且回合末摧毁1架 + 38515 2566 取消所有触发条件', () => {
  const hy = cleanCfg(4258, {stats: {hp: 1500, atk: 200, def: 400, spAtk: 450, spDef: 400, spd: 500}});
  const puni = cleanCfg(5000, {stats: {hp: 3000, atk: 200, def: 400, spAtk: 500, spDef: 400, spd: 100}});

  // 1. vs 5000 圣灵谱尼 (has puniOnDamaged): turn start steals 1-turn attack immunity, blocks Puni's attack, turn end destroys 1 executor (5->4)
  // Both sides use a skill so 源式阵列 does not immediately regenerate the destroyed executor at turnEnd!
  let st = createBattle({seed: 1211, mode: 'experimental', fighters: [hy, puni]}, data);
  const hyHpBefore = st.fighters[0].hp;
  st = stepBattle(st, [27680, 31140], data);
  assert.equal(huanyuanHasExecImmunityThisTurn(st.fighters[0], st), true, 'must record huanyuanExecImmRound this turn');
  assert.equal(st.fighters[1]._thisRoundAttackDmgDealt, 0, 'stolen 1-turn immunity must block Puni attack red damage');
  assert.equal(huanyuanExecutorCount(st, 0), 4, 'turn end must destroy 1 executor (5 -> 4)');
  assert.ok(st.fighters[0].hp >= hyHpBefore - 225, 'only non-attack side effect (906 15% maxHp=225) may touch HP');

  // 2. When executor count drops to 1, must NOT steal immunity
  let stOne = createBattle({seed: 1212, mode: 'experimental', fighters: [hy, puni]}, data);
  stOne.huanyuanExecutors[0] = 1;
  stOne = stepBattle(stOne, [WAIT, 31140], data);
  assert.equal(huanyuanHasExecImmunityThisTurn(stOne.fighters[0], stOne), false, 'count=1 must NOT steal immunity');
  assert.ok(stOne.fighters[1]._thisRoundAttackDmgDealt > 0, 'without stolen immunity, Puni attack must deal damage');

  // 3. vs shield foe + 38515 源·神庭轰坠 (2566 cancels ALL trigger conditions when executor immunity active!)
  const shieldFoe = dummyCfg(4995, {stats: {hp: 4000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 100}});
  let stUncond = createBattle({seed: 1213, mode: 'experimental', fighters: [hy, shieldFoe]}, data);
  let stCond = createBattle({seed: 1213, mode: 'experimental', fighters: [hy, shieldFoe]}, data);
  stUncond.fighters[1].shield = 500; // triggers stolen immunity!
  stUncond.fighters[0].stages.spAtk = -2;
  stCond.fighters[0].stages.spAtk = -2;
  grantDummyTurnEffect(stUncond.fighters[1], 3);
  grantDummyTurnEffect(stCond.fighters[1], 3);
  // Huanyuan moves FIRST (spd 500 > 100), has NO status, has statDown -2, and foe has turn effect:
  // - With executor immunity (stUncond): 2566 grants +150% amp even moving first, 2240 grants +40% power even without status, 2565 flips statDown AND clears foe turn effect!
  // - Without executor immunity (stCond): moving first skips 2566 +150% amp, no status skips 2240 +40% power, 2565 flips statDown and stops (does NOT clear foe turn effect)!
  stUncond = stepBattle(stUncond, [38515, WAIT], data);
  stCond = stepBattle(stCond, [38515, WAIT], data);
  assert.equal(huanyuanHasExecImmunityThisTurn(stUncond.fighters[0], stUncond), true);
  assert.equal(stUncond.fighters[0].stages.spAtk, 2, '2565 must convert -2 spAtk to +2');
  assert.equal(stUncond.fighters[1].effects.some(e => e.id === 47), false, '2566 uncond must let 2565 ALSO clear foe turn effect');
  assert.equal(stCond.fighters[1].effects.some(e => e.id === 47), true, 'without 2566 uncond, 2565 stops after flipping statDown');
  // Uncond attack raw strike damage (before shield) is vastly higher due to +40% power & +150% amp
  assert.ok(
    stUncond.fighters[0]._thisRoundAttackDmgDealt + 500 > stCond.fighters[0]._thisRoundAttackDmgDealt * 2,
    '2566 uncond must unlock +150% outgoing amp and 2240 +40% power even moving first with no status',
  );
  assert.ok(stUncond.fighters[0].effects.some(e => e.id === 191), '2566 must grant 2-turn reflectStatus(191)');
});

test('4258 环·源 觉醒: 源式崩坏（40%真伤+80%回血，>300封攻 / ≤300封属）+ 源式光垒（≤300回40%PP / >300敌下回合先制-1）', () => {
  const hy = cleanCfg(4258, {stats: {hp: 2000, atk: 200, def: 400, spAtk: 680, spDef: 400, spd: 500}});
  const foe = dummyCfg(4995, {stats: {hp: 4000, atk: 600, def: 350, spAtk: 200, spDef: 280, spd: 100}});

  // 1a. 源式崩坏 dmg > 300 -> 40% true dmg + 80% heal + foe blockAttack (blocks foe's attack next turn!)
  let stHi = createBattle({seed: 1221, mode: 'experimental', fighters: [hy, foe]}, data);
  stHi.fighters[0].hp = 1000;
  stHi = stepBattle(stHi, [35287, WAIT], data);
  const dealtHi = stHi.fighters[0]._thisRoundAttackDmgDealt;
  assert.ok(dealtHi > 300, `expected >300 attack dmg, got ${dealtHi}`);
  assert.equal(4000 - stHi.fighters[1].hp, dealtHi + Math.floor(dealtHi * 0.4), '源式崩坏 must add 40% true damage');
  assert.equal(stHi.fighters[0].hp, Math.min(2000, 1000 + Math.floor(dealtHi * 0.8)), '源式崩坏 must heal 80% of dealt');
  assert.ok(stHi.fighters[1].effects.some(e => e.spec?.op === 'blockAttack'), 'dmg > 300 must apply blockAttack to foe');
  // Next turn: foe attack is blocked!
  stHi = stepBattle(stHi, [WAIT, DUMMY_HIGH_ATK], data);
  assert.equal(stHi.fighters[1]._thisRoundAttackDmgDealt, 0, 'blockAttack from 源式崩坏 must nullify foe attack next turn');

  // 1b. 源式崩坏 dmg <= 300 -> foe blockStatus
  let stLo = createBattle({seed: 1222, mode: 'experimental', fighters: [hy, foe]}, data);
  grantDamageCap(stLo.fighters[1], 250, 3);
  stLo = stepBattle(stLo, [35189, WAIT], data);
  assert.ok(stLo.fighters[0]._thisRoundAttackDmgDealt <= 300);
  assert.ok(stLo.fighters[1].effects.some(e => e.spec?.op === 'blockStatus'), 'dmg <= 300 must apply blockStatus to foe');
  const loEvStart = stLo.events.length;
  stLo = stepBattle(stLo, [WAIT, DUMMY_STATUS], data);
  assert.ok(
    stLo.events.slice(loEvStart).some(e => e.text?.includes('因属性技能无效')),
    'blockStatus from 源式崩坏 must nullify foe status move next turn',
  );

  // 2a. 源式光垒 incoming dmg <= 300 -> restore 40% maxPp to all moves at turn end
  const tankHy = cleanCfg(4258, {stats: {hp: 2000, atk: 200, def: 800, spAtk: 400, spDef: 800, spd: 100}});
  const weakFoe = dummyCfg(4995, {stats: {hp: 3000, atk: 250, def: 350, spAtk: 200, spDef: 350, spd: 500}});
  let stPp = createBattle({seed: 1223, mode: 'experimental', fighters: [tankHy, weakFoe]}, data);
  for (const m of stPp.fighters[0].moves) m.pp = 1;
  // Use HP item (not PP item!) so PP recovery comes purely from 源式光垒
  stPp = stepBattle(stPp, [{type: 'item', item: 'hp'}, DUMMY_LOW_ATK], data);
  assert.ok(stPp.fighters[1]._thisRoundAttackDmgDealt > 0 && stPp.fighters[1]._thisRoundAttackDmgDealt <= 300);
  // 35189 MaxPP=20 -> +8 (1->9); 27680 MaxPP=5 -> +2 (1->3)
  assert.equal(stPp.fighters[0].moves[0].pp, 1 + 8, 'MaxPP 20 move must recover 40% (+8 PP)');
  assert.equal(stPp.fighters[0].moves[1].pp, 1 + 2, 'MaxPP 5 move must recover 40% (+2 PP)');

  // 2b. 源式光垒 incoming dmg > 300 -> foe next turn priority -1
  const glassHy = cleanCfg(4258, {stats: {hp: 2500, atk: 200, def: 150, spAtk: 400, spDef: 150, spd: 100}});
  const strongFoe = dummyCfg(4995, {stats: {hp: 3000, atk: 700, def: 350, spAtk: 200, spDef: 350, spd: 500}});
  let stPri = createBattle({seed: 1224, mode: 'experimental', fighters: [glassHy, strongFoe]}, data);
  stPri = stepBattle(stPri, [WAIT, DUMMY_HIGH_ATK], data);
  assert.ok(stPri.fighters[1]._thisRoundAttackDmgDealt > 300);
  const priDebuff = stPri.fighters[1].effects.find(e => e.id === 2139 && e.spec?.op === 'priority' && e.spec.a === -1);
  assert.ok(priDebuff, 'incoming dmg > 300 must apply priority -1 for next turn');
});

test('4258 环·源 觉醒: 源式阵列（未用技补1架、冷却 1→2→3→4）+ 阵亡后执行者转移至场上继续运行', () => {
  const hy = cleanCfg(4258, {stats: {hp: 1500, atk: 200, def: 400, spAtk: 400, spDef: 400, spd: 400}});
  const ally = dummyCfg(4995, {stats: {hp: 2000, atk: 300, def: 400, spAtk: 300, spDef: 400, spd: 400}});
  const foe = dummyCfg(4995, {stats: {hp: 4000, atk: 300, def: 400, spAtk: 300, spDef: 400, spd: 200}});

  // 1. 源式阵列 cooldown sequence: 1 -> 2 -> 3 -> 4
  let st = createBattle({seed: 1231, mode: 'experimental', fighters: [hy, foe]}, data);
  st.huanyuanExecutors[0] = 1;
  // Trigger #1 (both WAIT -> not both used skill) -> +1 (2), cd = 1
  st = stepBattle(st, [WAIT, WAIT], data);
  assert.equal(huanyuanExecutorCount(st, 0), 2);
  assert.equal(st.huanyuanArrayCd[0], 1, 'after 1st array trigger, CD must be 1');
  // Next round: CD ticks 1 -> 0, does NOT trigger
  st = stepBattle(st, [WAIT, WAIT], data);
  assert.equal(huanyuanExecutorCount(st, 0), 2, 'must not trigger while cooling down');
  assert.equal(st.huanyuanArrayCd[0], 0);
  // Trigger #2 -> +1 (3), cd = 2
  st = stepBattle(st, [WAIT, WAIT], data);
  assert.equal(huanyuanExecutorCount(st, 0), 3);
  assert.equal(st.huanyuanArrayCd[0], 2, 'after 2nd array trigger, CD must be 2');
  // Cool down 2 rounds (2 -> 1 -> 0)
  st = stepBattle(st, [WAIT, WAIT], data);
  st = stepBattle(st, [WAIT, WAIT], data);
  assert.equal(st.huanyuanArrayCd[0], 0);
  // Trigger #3 -> +1 (4), cd = 3
  st = stepBattle(st, [WAIT, WAIT], data);
  assert.equal(huanyuanExecutorCount(st, 0), 4);
  assert.equal(st.huanyuanArrayCd[0], 3, 'after 3rd array trigger, CD must be 3');
  // Cool down 3 rounds -> Trigger #4 -> +1 (5), cd = 4
  st = stepBattle(st, [WAIT, WAIT], data);
  st = stepBattle(st, [WAIT, WAIT], data);
  st = stepBattle(st, [WAIT, WAIT], data);
  st.huanyuanExecutors[0] = 3; // leave room < 5
  st = stepBattle(st, [WAIT, WAIT], data);
  assert.equal(huanyuanExecutorCount(st, 0), 4);
  assert.equal(st.huanyuanArrayCd[0], 4, 'after 4th array trigger, CD must cap at 4');

  // 2. On Huanyuan death, executors transfer to field and continue operating for replacement ally!
  const killer = cleanCfg(5000, {stats: {hp: 3000, atk: 200, def: 400, spAtk: 900, spDef: 400, spd: 600}});
  let stTr = createBattle({
    seed: 1232,
    mode: 'experimental',
    teams: [[hy, ally], [killer]],
  }, data);
  stTr.fighters[0].hp = 1;
  // Bypass turn-1 stolen immunity by giving killer a direct kill on turn 1 with 1 executor? No, keep 3 executors and let killer KO via non-attack or turn-end burn:
  stTr.huanyuanExecutors[0] = 3;
  stTr.fighters[0].statuses.push({id: 3, turns: 2}); // Burn KOs 1-HP Huanyuan at turnEnd
  stTr = stepBattle(stTr, [WAIT, WAIT], data);
  assert.equal(stTr.fighters[0].hp, 0, 'Huanyuan must be KO’d');
  assert.equal(stTr.huanyuanTransferred[0], true, 'executors must transfer on Huanyuan death');

  // Switch in replacement ally (slot 1)
  if (stTr.phase === 'switch') {
    stTr = stepBattle(stTr, [{type: 'switch', slot: 1}, null], data);
  }
  assert.equal(stTr.fighters[0].monsterId, 4995);
  const execBefore = huanyuanExecutorCount(stTr, 0);
  assert.ok(execBefore >= 2);
  // Next round vs Puni (both sides use a skill so 源式阵列 does not immediately regenerate): transferred executors steal 1-turn attack immunity for replacement ally and destroy 1 at turnEnd!
  stTr = stepBattle(stTr, [DUMMY_STATUS, 31140], data);
  assert.equal(stTr.fighters[1]._thisRoundAttackDmgDealt, 0, 'transferred executors must steal attack immunity for ally');
  assert.equal(huanyuanHasExecImmunityThisTurn(stTr.fighters[0], stTr), true, 'transferred ally must record executor immunity round');
  assert.equal(huanyuanExecutorCount(stTr, 0), execBefore - 1, 'transferred executors must destroy 1 at turnEnd');
});

test('4258 环·源 觉醒: 核心技能 716(攻技清PP) / 1717(属技下2回合攻伤-300) / 2565(弱化转强否则消回合) / 2240(解异+40%威力)', () => {
  const hy = cleanCfg(4258, {stats: {hp: 2000, atk: 200, def: 400, spAtk: 450, spDef: 400, spd: 500}});
  const foe = dummyCfg(4995, {stats: {hp: 4000, atk: 600, def: 350, spAtk: 200, spDef: 350, spd: 100}});

  // 1. 716 & 1717 (27681 孤虹流星)
  let st = createBattle({seed: 1241, mode: 'experimental', fighters: [hy, foe]}, data);
  // Round 1: Huanyuan uses 27681 (sets 716 + 1717), foe uses DUMMY_HIGH_ATK -> triggers 716 (1 random move PP -> 0) and NOT 1717!
  st = stepBattle(st, [27681, DUMMY_HIGH_ATK], data);
  assert.equal(st.fighters[1].moves.filter(m => m.pp === 0).length, 1, '716 must zero PP of 1 random foe move on foe attack');
  assert.equal(st.fighters[1].effects.some(e => e.spec?.op === 'foeAtkFlatReduce'), false, '1717 must NOT trigger on foe attack');

  // Round 2: foe uses DUMMY_STATUS -> triggers 1717 (-300 flat attack dmg for next 2 turns)!
  st = stepBattle(st, [WAIT, DUMMY_STATUS], data);
  assert.ok(st.fighters[1].effects.some(e => e.spec?.op === 'foeAtkFlatReduce' && e.spec.reduceFlat === 300),
    '1717 must arm -300 flat attack damage reduction on foe status move');

  // Compare Round 3 foe attack damage with vs without 1717
  let stNo1717 = createBattle({seed: 1242, mode: 'experimental', fighters: [hy, foe]}, data);
  let stWith1717 = createBattle({seed: 1242, mode: 'experimental', fighters: [hy, foe]}, data);
  stWith1717.fighters[1].effects.push({
    id: 171701, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'foe',
    spec: {op: 'foeAtkFlatReduce', reduceFlat: 300},
  });
  stNo1717 = stepBattle(stNo1717, [WAIT, DUMMY_HIGH_ATK], data);
  stWith1717 = stepBattle(stWith1717, [WAIT, DUMMY_HIGH_ATK], data);
  const diff1717 = stNo1717.fighters[1]._thisRoundAttackDmgDealt - stWith1717.fighters[1]._thisRoundAttackDmgDealt;
  assert.equal(diff1717, 300, `1717 must reduce foe attack damage by exactly 300, got diff=${diff1717}`);

  // 2. 2240 (on 38515 without executor immunity): clears self status & boosts power +40%
  let stNoSt = createBattle({seed: 1243, mode: 'experimental', fighters: [hy, foe]}, data);
  let stWithSt = createBattle({seed: 1243, mode: 'experimental', fighters: [hy, foe]}, data);
  stWithSt.fighters[0].statuses.push({id: 1, turns: 3}); // 中毒
  stNoSt = stepBattle(stNoSt, [38515, WAIT], data);
  stWithSt = stepBattle(stWithSt, [38515, WAIT], data);
  assert.equal(stWithSt.fighters[0].statuses.length, 0, '2240 must clear self status');
  assert.ok(
    stWithSt.fighters[0]._thisRoundAttackDmgDealt > stNoSt.fighters[0]._thisRoundAttackDmgDealt * 1.35,
    `2240 must boost power +40% when clearing status (${stNoSt.fighters[0]._thisRoundAttackDmgDealt} -> ${stWithSt.fighters[0]._thisRoundAttackDmgDealt})`,
  );
});

// ============================================================================
// 3. #4644 克雷弗德 (effectIcon:1845)
// ============================================================================

test('4644 克雷弗德: 初始守备状态（0构造减伤40% + 回合末攻技回1PP）', () => {
  const klf = cleanCfg(4644, {stats: {hp: 2000, atk: 450, def: 400, spAtk: 200, spDef: 400, spd: 300}});
  const klfNoSoul = cleanCfg(4644, {soul: {mode: 'off'}, stats: {hp: 2000, atk: 450, def: 400, spAtk: 200, spDef: 400, spd: 300}});
  const foe = dummyCfg(4995, {stats: {hp: 3000, atk: 600, def: 400, spAtk: 200, spDef: 400, spd: 500}});

  let stSoul = createBattle({seed: 1301, mode: 'experimental', fighters: [klf, foe]}, data);
  let stNoSoul = createBattle({seed: 1301, mode: 'experimental', fighters: [klfNoSoul, foe]}, data);
  assert.equal(keleifudeConstructCount(stSoul.fighters[0]), 0);
  assert.equal(keleifudeIsExcited(stSoul.fighters[0]), false);

  // Deplete all move PPs to 1 to verify turnEnd attack-move-only +1 PP recovery
  for (const m of stSoul.fighters[0].moves) m.pp = 1;

  // Use HP item (not PP item!) so PP recovery comes purely from 4644 turnEnd soul trait
  stSoul = stepBattle(stSoul, [{type: 'item', item: 'hp'}, DUMMY_HIGH_ATK], data);
  stNoSoul = stepBattle(stNoSoul, [{type: 'item', item: 'hp'}, DUMMY_HIGH_ATK], data);

  const dmgSoul = stSoul.fighters[1]._thisRoundAttackDmgDealt;
  const dmgNoSoul = stNoSoul.fighters[1]._thisRoundAttackDmgDealt;
  assert.ok(dmgNoSoul > 0);
  assert.ok(Math.abs(dmgSoul - Math.floor(dmgNoSoul * 0.6)) <= 2,
    `0-construct defensive must reduce incoming dmg by 40% (${dmgNoSoul} -> ${dmgSoul})`);

  // Slots 0(37354 Cat1), 3(37357 Cat1), 4(37358 Cat1) -> pp 1 -> 2; Slots 1(28725 Cat4), 2(28726 Cat4) -> remain 1!
  assert.equal(stSoul.fighters[0].moves[0].pp, 2, 'attack move 37354 must recover +1 PP at turn end');
  assert.equal(stSoul.fighters[0].moves[1].pp, 1, 'status move 28725 must NOT recover PP');
  assert.equal(stSoul.fighters[0].moves[2].pp, 1, 'status move 28726 must NOT recover PP');
  assert.equal(stSoul.fighters[0].moves[3].pp, 2, 'attack move 37357 must recover +1 PP at turn end');
  assert.equal(stSoul.fighters[0].moves[4].pp, 2, 'attack move 37358 must recover +1 PP at turn end');
});

test('4644 克雷弗德: 先出手构造 I(2149)/II(2150)/III(2151)/IV(2152) + 达2种转激发（攻技先制+1 + 增伤15%×构造数）', () => {
  const klf = cleanCfg(4644, {stats: {hp: 2000, atk: 450, def: 400, spAtk: 200, spDef: 400, spd: 500}});
  const foe = dummyCfg(4995, {stats: {hp: 5000, atk: 400, def: 400, spAtk: 200, spDef: 400, spd: 100}});

  let st = createBattle({seed: 1311, mode: 'experimental', fighters: [klf, foe]}, data);
  grantPlainStatusImmune(st.fighters[1], 10);

  // Round 1: 37354 (构造 I 2149) moving first clears foe turn effect + grants construct 1
  grantDummyTurnEffect(st.fighters[1], 3);
  st = stepBattle(st, [37354, WAIT], data);
  assert.equal(st.fighters[1].effects.some(e => e.id === 47), false, '构造 I (2149) must clear foe turn effect');
  assert.equal(keleifudeHasConstruct(st.fighters[0], 1), true);
  assert.equal(keleifudeIsExcited(st.fighters[0]), false, '1 construct is still defensive');

  // Round 2: 28725 (构造 II 2150) moving first grants 1-hit -50% incoming + construct 2 -> Excited!
  st = stepBattle(st, [28725, WAIT], data);
  assert.equal(keleifudeHasConstruct(st.fighters[0], 2), true);
  assert.equal(keleifudeIsExcited(st.fighters[0]), true, '2 constructs must switch to Excited state');
  assert.ok(st.fighters[0].effects.some(e => e.id === 2150 && e.hits === 1 && e.spec?.pct === -50), '构造 II must arm 1-hit -50%');

  // Round 3: 28726 (构造 III 2151) moving first refunds 1 PP + grants construct 3
  const ppBefore28726 = st.fighters[0].moves[2].pp;
  st = stepBattle(st, [28726, WAIT], data);
  assert.equal(keleifudeHasConstruct(st.fighters[0], 3), true);
  assert.equal(st.fighters[0].moves[2].pp, ppBefore28726, '构造 III (2151) must refund 1 PP');

  // Round 4: 37357 (构造 IV 2152) moving first grants +50% outgoing + construct 4
  st = stepBattle(st, [37357, WAIT], data);
  assert.equal(keleifudeHasConstruct(st.fighters[0], 4), true);
  assert.equal(keleifudeConstructCount(st.fighters[0]), 4);

  // Verify Excited state next turnStart: attack moves gain +1 priority (0-prio 37357 outspeeds faster foe's 0-prio DUMMY_HIGH_ATK!) AND +60% outgoing amp (4*15%)!
  const slowExcited = cleanCfg(4644, {stats: {hp: 2000, atk: 450, def: 400, spAtk: 200, spDef: 400, spd: 100}});
  const fastFoe = dummyCfg(4995, {stats: {hp: 5000, atk: 300, def: 400, spAtk: 200, spDef: 400, spd: 600}});
  let stEx = createBattle({seed: 1312, mode: 'experimental', fighters: [slowExcited, fastFoe]}, data);
  let stDef = createBattle({seed: 1312, mode: 'experimental', fighters: [slowExcited, fastFoe]}, data);
  for (const c of [1, 2, 3, 4]) keleifudeGrantConstruct(stEx.fighters[0], c);
  const evStart = stEx.events.length;
  stEx = stepBattle(stEx, [37357, DUMMY_HIGH_ATK], data);
  stDef = stepBattle(stDef, [37357, DUMMY_HIGH_ATK], data);
  const firstUse = stEx.events.slice(evStart).find(e => e.text?.includes('使用「'));
  assert.ok(firstUse?.text?.includes('克雷弗德'), `Excited +1 attack priority must outspeed faster foe 0-prio move, got: ${firstUse?.text}`);
  // Excited 4 constructs (+60% outgoing) + moving first (构造 IV +50%) deals far more than Defensive moving second
  assert.ok(stEx.fighters[0]._thisRoundAttackDmgDealt > stDef.fighters[0]._thisRoundAttackDmgDealt * 1.5,
    'Excited state must amplify outgoing damage by 15% × constructs');
});

test('4644 克雷弗德: 被控无法行动时德莱赫默追击（守备→激鸣雷封100%麻痹+300盾；激发→核威强袭300×电/机/电机最高克制）', () => {
  const klf = cleanCfg(4644, {stats: {hp: 2000, atk: 450, def: 400, spAtk: 200, spDef: 400, spd: 300}});
  // Water foe (3740 怒涛·沧岚, type 2): 电(5) is 2.0x -> 核威强袭 = 300 * 2 = 600!
  const waterFoe = dummyCfg(3740, {stats: {hp: 3000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 100}});

  // Case A: Defensive + controlled (睡眠 id=8) + chose skill -> 激鸣雷封 (100% Paralysis id=5 + 300 shield)
  let stDef = createBattle({seed: 1321, mode: 'experimental', fighters: [klf, waterFoe]}, data);
  stDef.fighters[0].statuses.push({id: 8, turns: 3}); // 睡眠 blocks action
  stDef = stepBattle(stDef, [37354, WAIT], data);
  assert.ok(stDef.fighters[1].statuses.some(s => s.id === 5), '守备德莱赫默追击必须 100% 令对手麻痹(5)');
  assert.equal(stDef.fighters[0].shield, 300, '守备德莱赫默追击必须附加 300 点护盾');

  // Case B: Excited (2 constructs) + controlled + chose skill -> 核威强袭 (300 * max(电2, 机0.5, 电机1.25) = 600 fixed dmg)
  let stEx = createBattle({seed: 1322, mode: 'experimental', fighters: [klf, waterFoe]}, data);
  keleifudeGrantConstruct(stEx.fighters[0], 1);
  keleifudeGrantConstruct(stEx.fighters[0], 2);
  stEx.fighters[0].statuses.push({id: 8, turns: 3});
  stEx = stepBattle(stEx, [37354, WAIT], data);
  assert.equal(3000 - stEx.fighters[1].hp, 600, '激发核威强袭对水系(电2倍)必须造成 600 点固定伤害');
});

test('4644 克雷弗德: 第五技能 37358（2155 <2先制-1吸1/3 / ≥2双无视；2153 无需先手复用全部已获构造；2154 主动令德莱赫默额外行动）', () => {
  const slowKlf = cleanCfg(4644, {stats: {hp: 2000, atk: 450, def: 400, spAtk: 200, spDef: 400, spd: 100}});
  const fastWaterFoe = dummyCfg(3740, {stats: {hp: 3000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 600}});

  // Case A: <2 constructs -> 2155 priority -1 + drain 1/3 maxHp (1000) + 2154 triggers 激鸣雷封 (+300 shield & Paralysis)
  let stLow = createBattle({seed: 1331, mode: 'experimental', fighters: [slowKlf, fastWaterFoe]}, data);
  stLow.fighters[0].hp = 500;
  stLow = stepBattle(stLow, [37358, WAIT], data);
  const redDmgA = stLow.fighters[0]._thisRoundAttackDmgDealt;
  assert.equal(3000 - stLow.fighters[1].hp, redDmgA + 1000, '2155 (<2) must drain 1/3 foe maxHp (1000)');
  assert.equal(stLow.fighters[0].hp, 1500, '2155 (<2) must heal self 1000');
  assert.equal(stLow.fighters[0].shield, 300, '2154 in defensive state must trigger 激鸣雷封 (+300 shield)');
  assert.ok(stLow.fighters[1].statuses.some(s => s.id === 5), '2154 in defensive state must inflict Paralysis(5)');

  // Case B: >=2 constructs (all 4 acquired), moving SECOND (foe uses +3 prio) ->
  // 2155 ignores self statDown & foe statUp; 2153 reuses ALL 4 constructs without moving first; 2154 triggers 核威强袭 (600 dmg)!
  let stHigh = createBattle({seed: 1332, mode: 'experimental', fighters: [slowKlf, fastWaterFoe]}, data);
  for (const c of [1, 2, 3, 4]) keleifudeGrantConstruct(stHigh.fighters[0], c);
  stHigh.fighters[0].stages.atk = -3;
  stHigh.fighters[1].stages.def = 3;
  grantDummyTurnEffect(stHigh.fighters[1], 3);
  const ppBefore37358 = stHigh.fighters[0].moves[4].pp;
  // Use a high-prio move from foe (foe moves first, Klf moves second)
  const fastUranus = dummyCfg(4126, {stats: {hp: 4000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 600}});
  let stReuse = createBattle({seed: 1333, mode: 'experimental', fighters: [slowKlf, fastUranus]}, data);
  for (const c of [1, 2, 3, 4]) keleifudeGrantConstruct(stReuse.fighters[0], c);
  stReuse.fighters[0].stages.atk = -3;
  stReuse.fighters[1].stages.def = 3;
  grantDummyTurnEffect(stReuse.fighters[1], 3);
  stReuse = stepBattle(stReuse, [37358, URANUS_PRIO3], data);
  assert.equal(stReuse.fighters[1].effects.some(e => e.id === 47), false, '2153 must reuse 构造 I (clear turn effect) even moving second');
  assert.ok(stReuse.fighters[0].effects.some(e => e.id === 2150 && e.spec?.pct === -50), '2153 must reuse 构造 II (-50% incoming)');
  assert.equal(stReuse.fighters[0].moves[4].pp, ppBefore37358, '2153 must reuse 构造 III (refund 1 PP)');
  // 2154 in excited state vs 4126 (电 type 5): max([5,6,122] vs 5) = 0.5 -> 150 fixed dmg added on top of red dmg
  const totalFoeLoss = 4000 - stReuse.fighters[1].hp;
  assert.equal(totalFoeLoss, stReuse.fighters[0]._thisRoundAttackDmgDealt + 150,
    '2154 in excited state must trigger 核威强袭 (300 * 0.5 = 150 fixed dmg vs 电)');
});

test('4644 克雷弗德: 核心技能 1876(反馈弱化封任意技) / 1747(消回合免1次异常) / 1600(切宠麻痹监控与未触发必暴)', () => {
  const klf = cleanCfg(4644, {stats: {hp: 2000, atk: 450, def: 400, spAtk: 200, spDef: 400, spd: 500}});
  const foe1 = dummyCfg(4995, {stats: {hp: 4000, atk: 300, def: 400, spAtk: 200, spDef: 400, spd: 100}});
  const foe2 = dummyCfg(4995, {stats: {hp: 4000, atk: 300, def: 400, spAtk: 200, spDef: 400, spd: 100}});

  // 1. 1876 (37354): transfer self statDown to foe -> foe's next skill (any category) is nullified!
  let st1876 = createBattle({seed: 1341, mode: 'experimental', fighters: [klf, foe1]}, data);
  st1876.fighters[0].stages.atk = -2;
  grantPlainStatusImmune(st1876.fighters[1], 4); // prevent 1398 paralysis so foe attempts skill
  st1876 = stepBattle(st1876, [37354, DUMMY_HIGH_ATK], data);
  assert.equal(st1876.fighters[0].stages.atk, 0, '1876 must clear self statDown');
  assert.equal(st1876.fighters[1].stages.atk, -2, '1876 must transfer statDown to foe');
  assert.equal(st1876.fighters[0].hp, st1876.fighters[0].maxHp, '1876 blockAnySkill must nullify foe DUMMY_HIGH_ATK');
  assert.ok(st1876.events.some(e => e.text?.includes('协议I·激')), '1876 blockAnySkill log must fire');

  // 2. 1747 + 1600 (37357): clear foe turn effect -> 1 charge immune status; 1600 paralyzes & watches voluntary switch!
  let st1600 = createBattle({seed: 1342, mode: 'experimental', teams: [[klf], [foe1, foe2]]}, data);
  grantDummyTurnEffect(st1600.fighters[1], 3);
  st1600 = stepBattle(st1600, [37357, WAIT], data);
  assert.equal(st1600.fighters[1].effects.some(e => e.id === 47), false, '1747 must clear foe turn effect');
  assert.ok(st1600.fighters[0].effects.some(e => e.id === 1747), '1747 must grant 1-charge status immunity');
  assert.ok(st1600.fighters[1].statuses.some(s => s.id === 5), '1600 must inflict Paralysis(5)');
  assert.ok(st1600.keleifude1600Watch?.[1], '1600 must register voluntary switch watch for side 1');
  // Next turn: opponent voluntarily switches to foe2 -> foe2 is 100% Paralyzed on switch-in!
  st1600 = stepBattle(st1600, [WAIT, {type: 'switch', slot: 1}], data);
  assert.equal(st1600.fighters[1].monsterId, 4995);
  assert.ok(st1600.fighters[1].statuses.some(s => s.id === 5), '1600 switch watch must paralyze newly switched-in foe');

  // 3. 1600 fallback: when foe is immune to Paralysis (use 5000 圣洁 so 1747 cannot wipe status immunity!), grants next 2 turns must-crit
  const puniImm = cleanCfg(5000, {stats: {hp: 4000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 100}});
  let st1600Miss = createBattle({seed: 1343, mode: 'experimental', fighters: [klf, puniImm]}, data);
  st1600Miss = stepBattle(st1600Miss, [37357, WAIT], data);
  assert.ok(st1600Miss.fighters[0].mustCritTurns >= 2, '1600 fallback must grant next 2 turns must-crit');
});

// ============================================================================
// 4. #4921 天堂极龙兽 (effectIcon:2117)
// ============================================================================

test('4921 天堂极龙兽: 开局耗20%体力上限等量提五维记录原上限 + 登场对手上限更低则对手上限+20%五维等量降', () => {
  const tt = cleanCfg(4921, {stats: {hp: 1000, atk: 400, def: 400, spAtk: 400, spDef: 400, spd: 400}});
  const lowHpFoe = dummyCfg(4995, {stats: {hp: 800, atk: 400, def: 400, spAtk: 400, spDef: 400, spd: 400}});
  const highHpFoe = dummyCfg(4995, {stats: {hp: 1200, atk: 400, def: 400, spAtk: 400, spDef: 400, spd: 400}});

  // Case A: foe maxHp (800) < recorded (1000) -> foe maxHp +160 (960), foe 5 stats -160 (240), tiantangProcs = 1
  const stLow = createBattle({seed: 1401, mode: 'experimental', fighters: [tt, lowHpFoe]}, data);
  assert.equal(stLow.fighters[0].traitState.tiantangRecordMaxHp, 1000, 'must record original maxHp 1000');
  assert.equal(stLow.fighters[0].maxHp, 800, 'battleStart must reduce self maxHp by 20% (1000 -> 800)');
  assert.equal(stLow.fighters[0].hp, 800);
  for (const k of ['atk', 'def', 'spAtk', 'spDef', 'spd']) {
    assert.equal(stLow.fighters[0].stats[k], 600, `battleStart must raise self ${k} by +200 (400 -> 600)`);
  }
  assert.equal(stLow.fighters[1].maxHp, 960, 'onEntry must raise lower-maxHp foe maxHp by +20% (800 -> 960)');
  for (const k of ['atk', 'def', 'spAtk', 'spDef', 'spd']) {
    assert.equal(stLow.fighters[1].stats[k], 240, `onEntry must lower foe ${k} by -160 (400 -> 240)`);
  }
  assert.equal(stLow.fighters[0].traitState.tiantangProcs, 1, 'onEntry proc must increment tiantangProcs');

  // Case B: foe maxHp (1200) >= recorded (1000) -> foe untouched, tiantangProcs = 0
  const stHigh = createBattle({seed: 1402, mode: 'experimental', fighters: [tt, highHpFoe]}, data);
  assert.equal(stHigh.fighters[1].maxHp, 1200, 'foe maxHp >= recorded must NOT change');
  assert.equal(stHigh.fighters[1].stats.atk, 400);
  assert.equal(stHigh.fighters[0].traitState.tiantangProcs, 0);
});

test('4921 天堂极龙兽: 进入异常匹配抗性 1号位(满PP) / 2号位(敌下回合封属) / 3号位(敌下回合封攻) 并累加满足次数', () => {
  // Configure 4921 with 0% resist chance on slots so test statuses deterministically land and match slots 1/2/3!
  const tt = cleanCfg(4921, {
    stats: {hp: 1500, atk: 400, def: 400, spAtk: 400, spDef: 400, spd: 200},
    resistance: {primary: 8, primaryPct: 0, secondary: 6, secondaryPct: 0, tertiary: 7, tertiaryPct: 0, otherPct: 0},
  });
  // Foe 4554 圣谕邪魇 has 28441 (100% Fear=7 -> matches tertiary slot 3!)
  const foeFear = cleanCfg(4554, {
    soul: {mode: 'off'},
    stats: {hp: 3000, atk: 300, def: 400, spAtk: 300, spDef: 400, spd: 500},
  });
  // Foe 5000 (soul off) has 25678 (100% Fatigue=6 -> matches secondary slot 2!)
  const foeFatigue = cleanCfg(5000, {
    soul: {mode: 'off'},
    stats: {hp: 3000, atk: 300, def: 400, spAtk: 300, spDef: 400, spd: 500},
  });
  // Foe 4125 (soul off) or 3613 (29199 / sleep): let's check primary slot 1 via a sleep move (4921's 1st slot=8 Sleep; 3613's 37193? Let's test via 4644 37354 Paralysis when primary=5!)
  const ttParaPrim = cleanCfg(4921, {
    stats: {hp: 1500, atk: 400, def: 400, spAtk: 400, spDef: 400, spd: 200},
    resistance: {primary: 5, primaryPct: 0, secondary: 6, secondaryPct: 0, tertiary: 7, tertiaryPct: 0, otherPct: 0},
  });
  const foePara = cleanCfg(4644, {
    soul: {mode: 'off'},
    stats: {hp: 3000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 500},
  });

  // 1. Primary slot (slot 1 = Paralysis 5): restores ALL move PP to max + procs +1
  let st1 = createBattle({seed: 1411, mode: 'experimental', fighters: [ttParaPrim, foePara]}, data);
  for (const m of st1.fighters[0].moves) m.pp = 1;
  st1 = stepBattle(st1, [WAIT, 37357], data); // 37357 has 1600 100% Paralysis(5)
  assert.ok(st1.fighters[0].statuses.some(s => s.id === 5), '4921 must enter Paralysis(5)');
  for (const m of st1.fighters[0].moves) {
    assert.equal(m.pp, m.maxPp, `primary slot match must restore move ${m.id} to full PP`);
  }
  assert.equal(st1.fighters[0].traitState.tiantangProcs, 1);

  // 2. Secondary slot (slot 2 = Fatigue 6): foe next turn status moves blocked + procs +1
  let st2 = createBattle({seed: 1412, mode: 'experimental', fighters: [tt, foeFatigue]}, data);
  st2 = stepBattle(st2, [WAIT, 25678], data); // 25678 has 936 100% Fatigue(6)
  assert.ok(st2.fighters[0].statuses.some(s => s.id === 6), '4921 must enter Fatigue(6)');
  assert.ok(st2.fighters[1].effects.some(e => e.id === 2117 && e.spec?.op === 'blockStatus'),
    'secondary slot match must block foe status moves next turn');
  assert.equal(st2.fighters[0].traitState.tiantangProcs, 1);

  // 3. Tertiary slot (slot 3 = Fear 7): foe next turn attack moves blocked + procs +1
  let st3 = createBattle({seed: 1413, mode: 'experimental', fighters: [tt, foeFear]}, data);
  st3 = stepBattle(st3, [WAIT, 28441], data); // 28441 has 100% Fear(7)
  assert.ok(st3.fighters[0].statuses.some(s => s.id === 7), '4921 must enter Fear(7)');
  assert.ok(st3.fighters[1].effects.some(e => e.id === 2117 && e.spec?.op === 'blockAttack'),
    'tertiary slot match must block foe attack moves next turn');
  assert.equal(st3.fighters[0].traitState.tiantangProcs, 1);
  // Verify foe attack move is actually blocked on next turn!
  st3 = stepBattle(st3, [WAIT, 36851], data);
  assert.equal(st3.fighters[1]._thisRoundAttackDmgDealt, 0, 'tertiary slot blockAttack must nullify foe attack next turn');
});

test('4921 天堂极龙兽: 战阶末 (1+满足次数)/4 回血（溢出转 tempMaxHp 不超原上限；未溢出下回合圣灵/光/圣灵光最优系别攻防）', () => {
  const tt = cleanCfg(4921, {stats: {hp: 1000, atk: 400, def: 400, spAtk: 400, spDef: 400, spd: 500}});
  const grassFoe = dummyCfg(3613, {stats: {hp: 4000, atk: 400, def: 400, spAtk: 400, spDef: 400, spd: 100}});

  // Case A: Overflow -> converts to tempMaxHp capped at tiantangRecordMaxHp (1000)
  // After battleStart: maxHp=800, hp=800, record=1000. procs=0 -> healRaw = 800 * 1/4 = 200 -> overflow 200 -> tempMaxHp=200 (effMax=1000)
  let stOv = createBattle({seed: 1421, mode: 'experimental', fighters: [tt, grassFoe]}, data);
  stOv = stepBattle(stOv, [WAIT, WAIT], data);
  assert.equal(stOv.fighters[0].tempMaxHp, 200, '200 overflow must convert to tempMaxHp=200');
  assert.equal(effectiveMaxHpOf(stOv.fighters[0]), 1000, 'effective maxHp must cap at tiantangRecordMaxHp (1000)');
  assert.equal(stOv.fighters[0].hp, 1000);
  // Another full-HP round must NOT exceed 1000!
  stOv = stepBattle(stOv, [WAIT, WAIT], data);
  assert.equal(effectiveMaxHpOf(stOv.fighters[0]), 1000, 'tempMaxHp must never exceed recorded maxHp 1000');

  // Case B: No overflow -> sets tiantangOptimalRound = next round; offense & defense use best of 圣灵(16)/光(12)/圣灵光(52)
  let stNoOv = createBattle({seed: 1422, mode: 'experimental', fighters: [tt, grassFoe]}, data);
  stNoOv.fighters[0].hp = 300; // missing 500 > healRaw 200 -> no overflow!
  stNoOv = stepBattle(stNoOv, [WAIT, WAIT], data);
  assert.equal(stNoOv.fighters[0].hp, 500, 'must heal 1/4 of 800 = 200 (300 -> 500)');
  assert.equal(stNoOv.fighters[0].tempMaxHp || 0, 0, 'no overflow must not add tempMaxHp');
  assert.equal(stNoOv.fighters[0].traitState.tiantangOptimalRound, stNoOv.round + 1);
  // Verify helper multipliers vs Grass(1): offense 52->0.5 upgraded to 16->2.0; defense 1 vs 52->1.25 improved to 1 vs 16->0.5
  const nextState = {round: stNoOv.round + 1};
  assert.equal(tiantangOptimalOffenseMult(stNoOv.fighters[0], stNoOv.fighters[1], data, 0.5, nextState), 2,
    'optimal offense vs Grass must pick 圣灵(16) = 2.0x');
  assert.equal(tiantangOptimalDefenseMult(stNoOv.fighters[1], stNoOv.fighters[0], 1, data, 1.25, nextState), 0.5,
    'optimal defense vs Grass must pick 圣灵(16) = 0.5x');

  // Verify live battle damage with optimal offense (2.0x vs 0.5x -> ~4x damage!)
  let stOptDmg = createBattle({seed: 1423, mode: 'experimental', fighters: [tt, grassFoe]}, data);
  let stBaseDmg = createBattle({seed: 1423, mode: 'experimental', fighters: [tt, grassFoe]}, data);
  stOptDmg.fighters[0].traitState.tiantangOptimalRound = 1; // active on round 1
  stOptDmg = stepBattle(stOptDmg, [38451, WAIT], data);
  stBaseDmg = stepBattle(stBaseDmg, [38451, WAIT], data);
  assert.ok(
    stOptDmg.fighters[0]._thisRoundAttackDmgDealt >= stBaseDmg.fighters[0]._thisRoundAttackDmgDealt * 3.5,
    `optimal offense (2.0x vs 0.5x) must deal ~4x dmg (${stBaseDmg.fighters[0]._thisRoundAttackDmgDealt} -> ${stOptDmg.fighters[0]._thisRoundAttackDmgDealt})`,
  );
});

test('4921 天堂极龙兽: 核心技能 2226 / 1688 / 2144 / 2524 / 1294 / 1799', () => {
  const tt = cleanCfg(4921, {stats: {hp: 1500, atk: 400, def: 400, spAtk: 400, spDef: 400, spd: 500}});
  const foe = dummyCfg(4995, {stats: {hp: 3000, atk: 800, def: 400, spAtk: 800, spDef: 400, spd: 100}});

  // 1. 2226 + 1688 (38450 临世圣歌): clear both statuses -> 1-hit immuneAttack; clear statUp/turn -> drain 1/3 (1000) + 衰弱(11)
  let st38450 = createBattle({seed: 1431, mode: 'experimental', fighters: [tt, foe]}, data);
  st38450.fighters[0].hp = 400;
  st38450.fighters[1].statuses.push({id: 1, turns: 3}); // 中毒
  st38450.fighters[1].stages.atk = 2;
  st38450 = stepBattle(st38450, [38450, DUMMY_HIGH_ATK], data);
  assert.equal(st38450.fighters[1].statuses.some(s => s.id === 1), false, '2226 must clear foe 中毒');
  assert.equal(st38450.fighters[1].stages.atk, 0, '1688 must clear foe statUp');
  assert.ok(st38450.events.some(e => e.text?.includes('陷入衰弱')), '1688 must inflict 衰弱(11)');
  assert.ok(st38450.events.some(e => e.text?.includes('吸取 1000 点体力')), '1688 must drain 1/3 foe maxHp (1000)');
  assert.equal(st38450.fighters[1]._thisRoundAttackDmgDealt, 0, '2226 1-hit immuneAttack must block foe attack');

  // 2. 2144 (29390 辉煌桎梏): next 2 turns both sides switch-blocked
  let st2144 = createBattle({seed: 1432, mode: 'experimental', fighters: [tt, foe]}, data);
  st2144 = stepBattle(st2144, [29390, WAIT], data);
  st2144 = stepBattle(st2144, [WAIT, WAIT], data); // delay:1 activates on round 2
  assert.equal(isSwitchBlocked(st2144.fighters[0], st2144), true, '2144 must switch-block self');
  assert.equal(isSwitchBlocked(st2144.fighters[1], st2144), true, '2144 must switch-block foe');

  // 3. 2524 + 1294 (38451 天狱反转):
  // 3a. With foe statUp -> 2524 adds foe max(atk,spAtk)=800 to attack stat & 1294 clears & inflicts 2 distinct random statuses
  let st38451Up = createBattle({seed: 1433, mode: 'experimental', fighters: [tt, foe]}, data);
  let st38451NoUp = createBattle({seed: 1433, mode: 'experimental', fighters: [tt, foe]}, data);
  st38451Up.fighters[1].stages.spAtk = 1; // boost spAtk (not def) so 2524 triggers purely
  st38451Up = stepBattle(st38451Up, [38451, WAIT], data);
  st38451NoUp = stepBattle(st38451NoUp, [38451, WAIT], data);
  assert.ok(
    st38451Up.fighters[0]._thisRoundAttackDmgDealt > st38451NoUp.fighters[0]._thisRoundAttackDmgDealt * 1.5,
    '2524 must add foe max(atk, spAtk) into attack stat when foe has statUp',
  );
  assert.equal(st38451Up.fighters[1].stages.spAtk, 0, '1294 must clear foe statUp');
  assert.equal(st38451Up.fighters[1].statuses.length, 2, '1294 on clear must inflict 2 distinct random statuses');
  // 3b. Without a successful clear, the nested fallback cannot trigger.
  const noUpRed = st38451NoUp.fighters[0]._thisRoundAttackDmgDealt;
  assert.equal(3000 - st38451NoUp.fighters[1].hp, noUpRed, '1294 without a clear must not drain');

  // 4. 1799 (38452 八荒极龙赦): moving last -> 100% Confusion(10); moving first -> blockAttack 1 hit on foe!
  const slowTt = cleanCfg(4921, {stats: {hp: 1500, atk: 400, def: 400, spAtk: 400, spDef: 400, spd: 100}});
  const fastFoe = dummyCfg(4995, {stats: {hp: 3000, atk: 300, def: 400, spAtk: 200, spDef: 400, spd: 600}});
  let st1799Last = createBattle({seed: 1434, mode: 'experimental', fighters: [slowTt, fastFoe]}, data);
  st1799Last = stepBattle(st1799Last, [38452, DUMMY_STATUS], data);
  assert.ok(st1799Last.fighters[1].statuses.some(s => s.id === 10), '1799 moving last must inflict 混乱(10)');

  let st1799First = createBattle({seed: 1435, mode: 'experimental', fighters: [tt, foe]}, data);
  st1799First = stepBattle(st1799First, [38452, DUMMY_HIGH_ATK], data);
  assert.equal(st1799First.fighters[1]._thisRoundAttackDmgDealt, 0, '1799 moving first must block foe next attack');
});

// ============================================================================
// 5. #4468 始皇帝·嬴政 (effectIcon:1678)
// ============================================================================

test('4468 始皇帝·嬴政: 常驻免疫臣服 + 首登100%令敌臣服 + 登场+2玺（上回合对手主动切宠额外+2玺）', () => {
  const yz = cleanCfg(4468, {stats: {hp: 1500, atk: 200, def: 400, spAtk: 500, spDef: 400, spd: 500}});
  const lead = dummyCfg(4995, {stats: {hp: 1500, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 300}});
  const foe1 = dummyCfg(4995, {stats: {hp: 3000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 200}});
  const foe2 = dummyCfg(4995, {stats: {hp: 3000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 200}});

  // 1. First entry: immune to 臣服(28), inflicts 臣服(28) on foe, gains +2 seals
  const st1 = createBattle({seed: 1501, mode: 'experimental', fighters: [yz, foe1]}, data);
  assert.equal(yingzhengBlocksStatus(st1.fighters[0], 28, st1), true, '嬴政 must permanently block 臣服(28)');
  assert.ok(st1.fighters[1].statuses.some(s => s.id === 28), 'first entry must inflict 臣服(28) on foe');
  assert.equal(yingzhengSeals(st1.fighters[0]), 2, 'first entry must grant 2 seals');

  // 2. Entry right after opponent voluntarily switched on previous round -> +4 seals!
  let st2 = createBattle({
    seed: 1502,
    mode: 'experimental',
    teams: [[lead, yz], [foe1, foe2]],
  }, data);
  // Round 1: foe voluntarily switches to foe2
  st2 = stepBattle(st2, [WAIT, {type: 'switch', slot: 1}], data);
  assert.equal(st2.lastVoluntarySwitchRound[1], st2.round);
  // Round 2: side 0 switches Yingzheng in -> +2 base +2 bonus = 4 seals!
  st2 = stepBattle(st2, [{type: 'switch', slot: 1}, WAIT], data);
  assert.equal(st2.fighters[0].monsterId, 4468);
  assert.ok(st2.fighters[1].statuses.some(s => s.id === 28), 'first entry on switch-in must inflict 臣服(28)');
  // Note: battlePhaseEnd also gives +1 seal because foe WAITed -> 4 + 1 = 5!
  assert.equal(yingzhengSeals(st2.fighters[0]), 5, 'entry after foe voluntary switch (+4) + foe no-skill (+1) = 5 seals');
});

test('4468 始皇帝·嬴政: 永昌玺 1–6 方累计效果全验（11%×s 增伤、37×s 固伤、回221+0PP回1、4方免控、5方压先制、6方敌禁切+君临天下）', () => {
  const yz = cleanCfg(4468, {stats: {hp: 1500, atk: 200, def: 400, spAtk: 450, spDef: 400, spd: 100}});
  const fastFoe = dummyCfg(4126, {stats: {hp: 5000, atk: 300, def: 400, spAtk: 300, spDef: 400, spd: 600}});

  // 1 & 2 seals: 11%*s outgoing amp & 37*s fixed dmg after attack
  let st0 = createBattle({seed: 1511, mode: 'experimental', fighters: [yz, fastFoe]}, data);
  let st3 = createBattle({seed: 1511, mode: 'experimental', fighters: [yz, fastFoe]}, data);
  yingzhengSetSeals(st0.fighters[0], 0);
  yingzhengSetSeals(st3.fighters[0], 3);
  st3.fighters[0].hp = 900;
  st3.fighters[0].moves[1].pp = 0; // 0-PP move should recover to 1 at battlePhaseEnd (3 seals)
  st0 = stepBattle(st0, [36386, WAIT], data);
  st3 = stepBattle(st3, [36386, WAIT], data);
  assert.ok(
    st3.fighters[0]._thisRoundAttackDmgDealt > st0.fighters[0]._thisRoundAttackDmgDealt * 1.28,
    `3 seals must boost attack dmg by 33% (${st0.fighters[0]._thisRoundAttackDmgDealt} -> ${st3.fighters[0]._thisRoundAttackDmgDealt})`,
  );
  // Fixed dmg = 37 * 3 = 111
  assert.equal(5000 - st3.fighters[1].hp, st3.fighters[0]._thisRoundAttackDmgDealt + 111, '3 seals must add 37*3=111 fixed dmg');
  assert.equal(st3.fighters[0].hp, 900 + 221, '3 seals must heal 221 HP at battlePhaseEnd');
  assert.equal(st3.fighters[0].moves[1].pp, 1, '3 seals must restore 0-PP move to 1 PP');

  // 4 seals: control immunity (tab=1)
  const foeFear = cleanCfg(4554, {soul: {mode: 'off'}, stats: {hp: 3000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 600}});
  let st4 = createBattle({seed: 1512, mode: 'experimental', fighters: [yz, foeFear]}, data);
  yingzhengSetSeals(st4.fighters[0], 4);
  st4 = stepBattle(st4, [WAIT, 28441], data);
  assert.equal(st4.fighters[0].statuses.length, 0, '4 seals must grant immunity to control status Fear(7)');

  // 5 seals: foe priority cannot exceed self priority (fastFoe +3 prio URANUS_PRIO3 capped to Yingzheng's 0-prio + 5-seal 36386? Use 36391 0-prio vs +3 prio when YZ is faster!)
  const fastYz = cleanCfg(4468, {stats: {hp: 1500, atk: 200, def: 400, spAtk: 450, spDef: 400, spd: 700}});
  const slowFoePrio3 = dummyCfg(4126, {stats: {hp: 5000, atk: 300, def: 400, spAtk: 300, spDef: 400, spd: 200}});
  let st5 = createBattle({seed: 1513, mode: 'experimental', fighters: [fastYz, slowFoePrio3]}, data);
  yingzhengSetSeals(st5.fighters[0], 5);
  const ev5Start = st5.events.length;
  st5 = stepBattle(st5, [36391, URANUS_PRIO3], data);
  assert.equal(yingzhengCapsFoePriority(st5.fighters[0], st5.fighters[1], st5), true);
  const firstUse5 = st5.events.slice(ev5Start).find(e => e.text?.includes('使用「'));
  assert.ok(firstUse5?.text?.includes('始皇帝·嬴政'), `5 seals must cap foe +3 prio to 0 so faster YZ acts first, got: ${firstUse5?.text}`);

  // 6 seals: foe next turn switchBlock + 6-turn 君临天下 (must-hit + must-crit + 221 true dmg)
  let st6 = createBattle({seed: 1514, mode: 'experimental', fighters: [fastYz, slowFoePrio3]}, data);
  yingzhengSetSeals(st6.fighters[0], 6);
  st6.fighters[1].effects.push({
    id: 426, kind: 'turn', turns: 3, hits: null, shield: null, bind: 'self',
    spec: {op: 'evade', dodge: 100},
  });
  st6 = stepBattle(st6, [36391, WAIT], data);
  assert.equal(yingzhengHasJunlinMustHitCrit(st6.fighters[0], st6), true, '6 seals must activate 君临天下');
  assert.ok(st6.fighters[0]._thisRoundAttackDmgDealt > 0, '君临天下 must grant must-hit through 100% dodge');
  // Total extra dmg = 37*6 (222 fixed) + 221 true dmg = 443!
  assert.equal(
    5000 - st6.fighters[1].hp,
    st6.fighters[0]._thisRoundAttackDmgDealt + 222 + 221,
    '6 seals must deal 37*6=222 fixed + 221 true dmg',
  );
  // Verify 6-seal next-turn switchBlock on foe (use WAIT so 36391's 1767 doesn't clear foe's own turn effects!)
  let st6Lock = createBattle({seed: 1515, mode: 'experimental', fighters: [fastYz, slowFoePrio3]}, data);
  yingzhengSetSeals(st6Lock.fighters[0], 6);
  st6Lock = stepBattle(st6Lock, [WAIT, WAIT], data);
  assert.equal(isSwitchBlocked(st6Lock.fighters[1], st6Lock), true, '6 seals must switch-block foe on next turn');
});

test('4468 始皇帝·嬴政: 战阶末永昌玺增减、击败归0 + 君临天下6回合结束惩罚（清PP+血降1+下回合禁切）', () => {
  const yz = cleanCfg(4468, {stats: {hp: 1500, atk: 200, def: 400, spAtk: 500, spDef: 400, spd: 500}});
  const foe1 = dummyCfg(4995, {stats: {hp: 4000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 100}});
  const foe2 = dummyCfg(4995, {stats: {hp: 4000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 100}});

  // 1. Foe uses skill -> -1 seal; foe doesn't use skill -> +1 seal; KO foe -> seals = 0
  let st = createBattle({seed: 1521, mode: 'experimental', teams: [[yz], [foe1, foe2]]}, data);
  assert.equal(yingzhengSeals(st.fighters[0]), 2);
  st = stepBattle(st, [WAIT, DUMMY_STATUS], data);
  assert.equal(yingzhengSeals(st.fighters[0]), 1, 'foe used skill must decrement seals (2 -> 1)');
  st = stepBattle(st, [WAIT, WAIT], data);
  assert.equal(yingzhengSeals(st.fighters[0]), 2, 'foe did not use skill must increment seals (1 -> 2)');
  st.fighters[1].hp = 10;
  // Use 36391 夷灭 (no 1900 seal-gain side effect) so KO reset to 0 is observed purely
  st = stepBattle(st, [36391, WAIT], data);
  assert.equal(st.fighters[1].hp, 0);
  assert.equal(yingzhengSeals(st.fighters[0]), 0, 'KOing foe must reset seals to 0');

  // 2. 君临天下 6-turn expiration penalty: all PP -> 0, HP -> 1, next turn self switch-blocked
  let stJl = createBattle({seed: 1522, mode: 'experimental', fighters: [yz, foe1]}, data);
  yingzhengSetSeals(stJl.fighters[0], 6);
  for (let r = 0; r < 6; r++) {
    stJl = stepBattle(stJl, [WAIT, WAIT], data);
  }
  assert.equal(stJl.fighters[0].hp, 1, '君临天下 expiration must drop HP to 1');
  for (const m of stJl.fighters[0].moves) {
    assert.equal(m.pp, 0, `君临天下 expiration must empty move ${m.id} PP`);
  }
  assert.equal(yingzhengIsSelfSwitchBlocked(stJl.fighters[0], {round: stJl.round + 1}), true,
    '君临天下 expiration must block self switch next round');
});

test('4468 始皇帝·嬴政: 第五技能 36392 八方无人来朝（1906 限1次、清回合盾罩、满体满PP、置6玺7回合锁玺、击败或到期惩罚）', () => {
  const yz = cleanCfg(4468, {stats: {hp: 1500, atk: 200, def: 400, spAtk: 500, spDef: 400, spd: 500}});
  const foe1 = dummyCfg(4995, {stats: {hp: 5000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 100}});
  const foe2 = dummyCfg(4995, {stats: {hp: 5000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 100}});

  // 1. First cast: clears foe turn/shield/barrier, full HP & PP, sets 6 seals, locks seals for 7 turns (foe using skill does NOT reduce seals!)
  let st = createBattle({seed: 1531, mode: 'experimental', teams: [[yz], [foe1, foe2]]}, data);
  st.fighters[0].hp = 300;
  for (const m of st.fighters[0].moves) m.pp = 1;
  grantDummyTurnEffect(st.fighters[1], 3);
  st.fighters[1].shield = 400;
  st.fighters[1].barrier = 400;
  st = stepBattle(st, [36392, DUMMY_STATUS], data);
  assert.equal(st.fighters[1].effects.some(e => e.id === 47), false, '1906 must clear foe turn effect');
  assert.equal(st.fighters[1].shield, 0, '1906 must clear foe shield');
  assert.equal(st.fighters[1].barrier, 0, '1906 must clear foe barrier');
  assert.equal(st.fighters[0].hp, 1500, '1906 must restore full HP');
  // 自然扣 PP 位于行动结束时：1906 先回满全部技能 PP，行动结束再扣本次使用技能 36392 的 1 点 PP
  for (const m of st.fighters[0].moves) {
    assert.equal(m.pp, m.id === 36392 ? m.maxPp - 1 : m.maxPp, `1906 must restore move ${m.id} to full PP (used move pays -1 at action end)`);
  }
  assert.equal(yingzhengSeals(st.fighters[0]), 6, '1906 must set seals to 6 and lock against foe skill drop');
  assert.equal(st.fighters[0].traitState.yingzheng1906Used, true);
  assert.equal(st.fighters[0].traitState.yingzhengLockTurns, 6, '7-turn lock ticks once at battlePhaseEnd -> 6 left');

  // Second cast in same battle (after refilling 36392 PP) must NOT re-trigger 1906!
  st.fighters[0].moves.find(m => m.id === 36392).pp = 1;
  st.fighters[0].hp = 500;
  st.fighters[1].shield = 300;
  st = stepBattle(st, [36392, WAIT], data);
  assert.equal(st.fighters[0].hp, 500 + 221, '2nd cast of 36392 must NOT full-heal (only 3-seal +221 heal)');

  // KO during 7-turn lock triggers immediate end penalty (HP=1, PP=0, next round switch-blocked)!
  st.fighters[1].hp = 10;
  st = stepBattle(st, [36386, WAIT], data);
  assert.equal(st.fighters[1].hp, 0);
  assert.equal(st.fighters[0].hp, 1, 'KO during 7-turn lock must trigger penalty (HP -> 1)');
  for (const m of st.fighters[0].moves) assert.equal(m.pp, 0, 'KO during 7-turn lock must empty PP');
});

test('4468 始皇帝·嬴政: 核心技能 1899/1900/761 / 1058 / 1901/1902/1903 / 1904/1905', () => {
  const yz = cleanCfg(4468, {stats: {hp: 1500, atk: 200, def: 400, spAtk: 500, spDef: 400, spd: 500}});
  const foe = dummyCfg(4995, {stats: {hp: 4000, atk: 300, def: 400, spAtk: 300, spDef: 400, spd: 100}});

  // 1. 36386 君命: 1899 (+1 prio/seal), 1900 (clear turn -> Fatigue 6; else +1 seal), 761 (1-turn 100% heal reduce during same round!)
  const foeHeal761 = cleanCfg(4444, {soul: {mode: 'off'}, stats: {hp: 2400, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 100}});
  let st36386a = createBattle({seed: 1541, mode: 'experimental', fighters: [yz, foeHeal761]}, data);
  grantDummyTurnEffect(st36386a.fighters[1], 3);
  st36386a = stepBattle(st36386a, [36386, WAIT], data);
  assert.equal(st36386a.fighters[1].effects.some(e => e.id === 47), false, '1900 must clear foe turn effect');
  assert.ok(st36386a.fighters[1].statuses.some(s => s.id === 6), '1900 clear success must inflict 疲惫(6)');
  assert.ok(st36386a.events.some(e => e.text?.includes('恢复体力效果减少 100%')), '761 must apply 100% healReduce');
  // Verify 761 actively blocks same-round heal when foe acts second (give foe status immunity so 1900 Fatigue doesn't stop foe's heal move)
  let st761Live = createBattle({seed: 1549, mode: 'experimental', fighters: [yz, foeHeal761]}, data);
  st761Live.fighters[1].hp = 1000;
  st761Live.fighters[1].statuses.push({id: 1, turns: 3}); // makes 29346 attempt 1/4 maxHp (600) heal
  st761Live = stepBattle(st761Live, [36386, 29346], data);
  assert.ok(st761Live.events.some(e => e.text?.includes('无法通过自身技能恢复体力')), '761 must block foe same-round skill heal');
  // Also verify applyHealReduce helper directly
  assert.equal(applyHealReduce({effects: [{id: 761, kind: 'turn', turns: 1, spec: {op: 'healReduce', pct: 100}}]}, 500), 0);
  assert.equal(applyHealReduce({effects: [{id: 761, kind: 'turn', turns: 1, spec: {op: 'healReduce', pct: 50}}]}, 500), 250);

  let st36386b = createBattle({seed: 1542, mode: 'experimental', fighters: [yz, foe]}, data);
  yingzhengSetSeals(st36386b.fighters[0], 2);
  st36386b = stepBattle(st36386b, [36386, DUMMY_STATUS], data); // no foe turn effect -> +1 seal (2+1-1=2)
  assert.equal(yingzhengSeals(st36386b.fighters[0]), 2, '1900 no-turn-effect must grant +1 seal (2 + 1 - 1 = 2)');

  // 2. 28211 群生俯首: 1058 -> 100% 臣服(28), fallback 2-turn blockAttack on foe
  let st1058 = createBattle({seed: 1543, mode: 'experimental', fighters: [yz, foe]}, data);
  grantPlainStatusImmune(st1058.fighters[1], 4);
  st1058 = stepBattle(st1058, [28211, DUMMY_HIGH_ATK], data);
  assert.ok(st1058.fighters[1].effects.some(e => e.id === 1058 && e.spec?.op === 'blockAttack'), '1058 fallback must block foe attacks');
  assert.equal(st1058.fighters[1]._thisRoundAttackDmgDealt, 0, '1058 blockAttack must nullify foe attack');

  // 3. 28212 天下一国: 1901 (+1, >=3 seals -> +2), 1902 (+2 seals), 1903 (221 drain per 2 seals)
  let st28212 = createBattle({seed: 1544, mode: 'experimental', fighters: [yz, foe]}, data);
  yingzhengSetSeals(st28212.fighters[0], 4); // >= 3 -> +2 all stats; 1902 -> 6 seals; 1903 -> floor(6/2)*221 = 663 drain!
  st28212.fighters[0].hp = 500;
  st28212 = stepBattle(st28212, [28212, WAIT], data);
  assert.equal(st28212.fighters[0].stages.spAtk, 2, '1901 with >=3 seals must double to +2 all stats');
  assert.equal(yingzhengSeals(st28212.fighters[0]), 6, '1902 must add +2 seals (capped at 6)');
  assert.equal(4000 - st28212.fighters[1].hp, 663, '1903 with 6 seals must drain 3 * 221 = 663 HP');

  // 4. 36391 夷灭: 1904 (foe statUp -> +3 prio), 1905 (>=3 seals -> ignore 37% foe def/spDef)
  const slowYz = cleanCfg(4468, {stats: {hp: 1500, atk: 200, def: 400, spAtk: 500, spDef: 400, spd: 100}});
  const fastFoe = dummyCfg(4995, {stats: {hp: 4000, atk: 300, def: 500, spAtk: 300, spDef: 500, spd: 600}});
  let st1904 = createBattle({seed: 1545, mode: 'experimental', fighters: [slowYz, fastFoe]}, data);
  yingzhengSetSeals(st1904.fighters[0], 0);
  st1904.fighters[1].stages.atk = 1; // foe has statUp -> 1904 grants +3 prio!
  const ev1904 = st1904.events.length;
  st1904 = stepBattle(st1904, [36391, DUMMY_LOW_ATK], data); // DUMMY_LOW_ATK is +1 prio, 1904 gives +3!
  const first1904 = st1904.events.slice(ev1904).find(e => e.text?.includes('使用「'));
  assert.ok(first1904?.text?.includes('始皇帝·嬴政'), `1904 must grant +3 prio when foe has statUp, got: ${first1904?.text}`);

  // 1905: compare 2 seals (no ignoreDef) vs 3 seals (37% ignoreDef) — normalize 11% seal amp (1.33 vs 1.22 = 1.09x; with 37% def ignore, ratio is ~1.09 / 0.63 ≈ 1.73x!)
  let st2Seals = createBattle({seed: 1546, mode: 'experimental', fighters: [yz, fastFoe]}, data);
  let st3Seals = createBattle({seed: 1546, mode: 'experimental', fighters: [yz, fastFoe]}, data);
  yingzhengSetSeals(st2Seals.fighters[0], 2);
  yingzhengSetSeals(st3Seals.fighters[0], 3);
  st2Seals = stepBattle(st2Seals, [36391, WAIT], data);
  st3Seals = stepBattle(st3Seals, [36391, WAIT], data);
  assert.ok(
    st3Seals.fighters[0]._thisRoundAttackDmgDealt > st2Seals.fighters[0]._thisRoundAttackDmgDealt * 1.5,
    `1905 (>=3 seals) must ignore 37% spDef (${st2Seals.fighters[0]._thisRoundAttackDmgDealt} -> ${st3Seals.fighters[0]._thisRoundAttackDmgDealt})`,
  );
});

// ============================================================================
// 6. #4717 原始黑洞·尤纳斯 (effectIcon:1919)
// ============================================================================

test('4717 原始黑洞·尤纳斯: 6v6未破功免疫常规攻技+每回合+1%上限（可被穿盔穿透）；首次受技能伤害后破功失免且每回合-10%上限', () => {
  const yn = cleanCfg(4717, {stats: {hp: 2000, atk: 200, def: 500, spAtk: 450, spDef: 500, spd: 200}});
  const allyA = dummyCfg(4995, {stats: {hp: 2500, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 200}});
  const allyB = dummyCfg(4995, {stats: {hp: 2500, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 200}});
  // Foe 4930 (soul off) has 29420 (SE 1926 ignoreAttackImmune 2 hits) + 38484 attack
  const foePierce = cleanCfg(4930, {soul: {mode: 'off'}, stats: {hp: 3000, atk: 450, def: 400, spAtk: 450, spDef: 400, spd: 500}});

  // Team total maxHp = 7000 -> Younasi 2000 * 2 < 7000 -> NOT broken!
  let st = createBattle({
    seed: 1601,
    mode: 'experimental',
    teams: [[yn, allyA, allyB], [foePierce]],
  }, data);
  assert.equal(younasiIsAttackImmune(st.fighters[0], st), true, '6v6 with enough alive allies must start unbroken & attack-immune');

  // Round 1: foe attacks without pierce -> blocked (0 dmg) AND Younasi maxHp rises +1% (2000 -> 2020)!
  st = stepBattle(st, [WAIT, 38484], data);
  assert.equal(st.fighters[1]._thisRoundAttackDmgDealt, 0, 'unbroken Younasi must be immune to normal attacks');
  assert.equal(st.fighters[0].maxHp, 2020, 'unbroken Younasi must gain +1% maxHp at turnStart (2000 -> 2020)');
  assert.equal(younasiIsAttackImmune(st.fighters[0], st), true, 'must stay unbroken after immune hit');

  // Round 2: foe casts 29420 (1926 ignoreAttackImmune) -> Round 3: foe pierces Younasi with 38484 -> BREAKS Younasi!
  st = stepBattle(st, [WAIT, 29420], data);
  st = stepBattle(st, [WAIT, 38484], data);
  assert.ok(st.fighters[1]._thisRoundAttackDmgDealt > 0, 'ignoreAttackImmune (穿盔) must pierce Younasi immunity');
  assert.equal(younasiIsAttackImmune(st.fighters[0], st), false, 'taking skill damage must break Younasi permanently');

  // Round 4: broken Younasi loses 10% maxHp at turnStart AND takes normal attack damage!
  const maxBeforeBreakTurn = st.fighters[0].maxHp;
  const expectedLoss = Math.floor(maxBeforeBreakTurn * 0.1);
  // 1303 now drains before the strike. Keep the target alive to isolate attack immunity.
  st.fighters[0].hp = maxBeforeBreakTurn;
  st = stepBattle(st, [WAIT, 38484], data);
  assert.equal(st.fighters[0].maxHp, maxBeforeBreakTurn - expectedLoss, 'broken Younasi must lose 10% maxHp at turnStart');
  assert.ok(st.fighters[1]._thisRoundAttackDmgDealt > 0, 'broken Younasi must no longer be immune to attacks');
});

test('4717 原始黑洞·尤纳斯: 仅攻击技能红伤破功，固伤/百分比/真伤粉伤不破免疫且继续+1%上限（实机 Loss #4 回归）', () => {
  const yn = cleanCfg(4717, {stats: {hp: 2000, atk: 200, def: 500, spAtk: 450, spDef: 500, spd: 200}});
  const allyA = dummyCfg(4995, {stats: {hp: 2500, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 200}});
  const allyB = dummyCfg(4995, {stats: {hp: 2500, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 200}});
  // Foe 4717 (soul off) uses 28941 无望深空 (status skill dealing fixed + attribute pink damage) then 37752 (normal attack)
  const pinkFoe = cleanCfg(4717, {soul: {mode: 'off'}, stats: {hp: 1200, atk: 200, def: 400, spAtk: 550, spDef: 400, spd: 500}});

  let st = createBattle({
    seed: 1609,
    mode: 'experimental',
    teams: [[yn, allyA, allyB], [pinkFoe]],
  }, data);
  st.fighters[0].stages.spAtk = 2; // trigger 1209 fixed damage + 2253 attribute damage

  // Round 1: 28941 deals fixed + attribute pink damage to Younasi -> MUST NOT break Younasi attack immunity!
  const hpAfterTurnStart = 2000 + Math.floor(2000 * 0.01);
  st = stepBattle(st, [WAIT, 28941], data);
  assert.ok(st.fighters[0].hp < hpAfterTurnStart, `Younasi must actually take pink damage (${st.fighters[0].hp} < ${hpAfterTurnStart})`);
  assert.equal(younasiIsAttackImmune(st.fighters[0], st), true, 'pink/fixed/attribute damage MUST NOT break Younasi attack immunity');

  // Round 2: Younasi must STILL gain +1% maxHp (not -10%) and STILL block normal attack 37751!
  const maxBeforeR2 = st.fighters[0].maxHp;
  const expectedGainR2 = Math.floor(maxBeforeR2 * 0.01);
  st = stepBattle(st, [WAIT, 37751], data);
  assert.equal(st.fighters[0].maxHp, maxBeforeR2 + expectedGainR2, 'unbroken Younasi must still gain +1% maxHp after taking pink damage');
  assert.equal(st.fighters[1]._thisRoundAttackDmgDealt, 0, 'unbroken Younasi must still block normal attacks on next round');
  assert.equal(younasiIsAttackImmune(st.fighters[0], st), true, 'Younasi must remain unbroken across consecutive pink-damage turns');
});

test('4717 原始黑洞·尤纳斯: 1v1首回合自身上限≥全队总上限一半立刻破功（-10%上限）', () => {
  const yn = cleanCfg(4717, {stats: {hp: 1000, atk: 200, def: 400, spAtk: 450, spDef: 400, spd: 200}});
  const foe = dummyCfg(4995, {stats: {hp: 3000, atk: 400, def: 400, spAtk: 200, spDef: 400, spd: 500}});

  // 1v1: self maxHp 1000 * 2 >= teamTotal 1000 -> breaks on Round 1 turnStart!
  let st = createBattle({seed: 1611, mode: 'experimental', fighters: [yn, foe]}, data);
  st = stepBattle(st, [WAIT, DUMMY_HIGH_ATK], data);
  assert.equal(younasiIsAttackImmune(st.fighters[0], st), false, '1v1 must immediately break on round 1 turnStart');
  assert.equal(st.fighters[0].maxHp, 900, '1v1 round 1 must lose 10% maxHp (1000 -> 900)');
  assert.ok(st.fighters[1]._thisRoundAttackDmgDealt > 0, 'broken Younasi must take damage on round 1');
});

test('4717 原始黑洞·尤纳斯: 核心技能 1209/2253(虚空系体力差固伤) / 2240/2034(精确50%减伤不双乘) / 2254(耗上限永久增伤) / 1960(击败2回合锁强)', () => {
  const yn = cleanCfg(4717, {stats: {hp: 1500, atk: 200, def: 400, spAtk: 500, spDef: 400, spd: 500}});
  const allyA = dummyCfg(4995, {stats: {hp: 2000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 200}});
  const allyB = dummyCfg(4995, {stats: {hp: 2000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 200}});
  // Foe 4947 不灭战魂·盖亚 (type 78): Void(226) effectiveness is 1.25x!
  const gaiaFoe = dummyCfg(4947, {stats: {hp: 2500, atk: 500, def: 400, spAtk: 300, spDef: 400, spd: 100}});

  // 1. 28941 无望深空: 1139 (Silence roundEndDot 1/8 maxHp=312) + 1209 (clear both up/down, 35 * 6 = 210) + 2253 (100% HP diff * Void 1.25x = 968)
  let st28941 = createBattle({seed: 1621, mode: 'experimental', teams: [[yn, allyA, allyB], [gaiaFoe]]}, data);
  st28941.fighters[0].stages.spAtk = 2;
  st28941.fighters[0].stages.def = -1;
  st28941.fighters[1].stages.atk = 3; // totalStages = 2 + 1 + 3 = 6 -> 1209 = 6 * 35 = 210 fixed dmg!
  // Before 28941: self hp = 1500 + 15 (1% turnStart) = 1515, foe hp = 2500 -> after 1209 (210): foe hp = 2290
  // HP diff = |1515 - 2290| = 775 -> 2253 = floor(775 * 1.0 * 1.25) = 968 fixed dmg; Silence roundEndDot = floor(2500 / 8) = 312!
  st28941 = stepBattle(st28941, [28941, WAIT], data);
  assert.equal(st28941.fighters[0].stages.spAtk, 0);
  assert.equal(st28941.fighters[0].stages.def, 0);
  assert.equal(st28941.fighters[1].stages.atk, 0);
  assert.ok(st28941.events.some(e => e.text?.includes('清除双方共 6 段能力变化') && e.text?.includes('210 点固定伤害')));
  assert.ok(st28941.events.some(e => e.text?.includes('775 × 100% × 克制 1.25 = 968')));
  assert.equal(2500 - st28941.fighters[1].hp, 210 + 968 + 312,
    `1209 (210) + 2253 Void 1.25x (968) + 1139 Silence DoT (312) must total 1490, got ${2500 - st28941.fighters[1].hp}`);

  // 2. 37751 瞬影绝冥: 2034 消除成功、追控被免才减伤
  const foePlain = dummyCfg(4995, {stats: {hp: 4000, atk: 600, def: 400, spAtk: 200, spDef: 400, spd: 100}});
  let st2034 = createBattle({seed: 1622, mode: 'experimental', fighters: [yn, foePlain]}, data); // 1v1 -> broken so takes attack dmg
  let stNo2034 = createBattle({seed: 1622, mode: 'experimental', fighters: [yn, foePlain]}, data);
  st2034.fighters[0].statuses.push({id: 1, turns: 3}); // 中毒 -> cleared by 2240
  st2034.fighters[1].effects.push({id: 9999, kind: 'turn', turns: 2, spec: {op: 'noop'}},
    {id: 2098, kind: 'turn', turns: null, countBased: true, spec: {op: 'immuneStatusCharges', left: 1}});
  st2034 = stepBattle(st2034, [37751, DUMMY_HIGH_ATK], data);
  stNo2034 = stepBattle(stNo2034, [WAIT, DUMMY_HIGH_ATK], data);
  assert.equal(st2034.fighters[0].statuses.length, 0, '2240 must clear self status');
  const dmgWith2034 = st2034.fighters[1]._thisRoundAttackDmgDealt;
  const dmgNo2034 = stNo2034.fighters[1]._thisRoundAttackDmgDealt;
  assert.ok(
    dmgWith2034 >= Math.floor(dmgNo2034 * 0.42) && dmgWith2034 <= Math.ceil(dmgNo2034 * 0.58),
    `2034 must halve incoming attack dmg once (0.5x, not 0.25x): ${dmgNo2034} -> ${dmgWith2034}`,
  );

  // 3. 28942 宇宙胎动: 2254 sacrifices 10% maxHp -> +1% permanent outgoing amp per 10 HP lost
  let st2254 = createBattle({seed: 1623, mode: 'experimental', teams: [[yn, allyA, allyB], [foePlain]]}, data);
  // Round 1 turnStart: 1500 -> 1515; 2254 loss = floor(1515 * 0.1) = 151 -> gainPct = floor(151 / 10) * 1 = 15%!
  st2254 = stepBattle(st2254, [28942, WAIT], data);
  assert.equal(st2254.fighters[0].maxHp, 1515 - 151, '2254 must consume 10% maxHp');
  assert.equal(st2254.fighters[0].traitState.younasi2254AmpPct, 15, '2254 must grant +15% permanent outgoing amp');
  assert.equal(younasi2254OutgoingMul(st2254.fighters[0]), 1.15);

  // 4. 37752 黑暗之扉: 1960 KO foe -> 2 turns lockStatUp
  const foeLow = dummyCfg(4995, {stats: {hp: 100, atk: 200, def: 200, spAtk: 200, spDef: 200, spd: 100}});
  const foeBack = dummyCfg(4995, {stats: {hp: 3000, atk: 200, def: 200, spAtk: 200, spDef: 200, spd: 100}});
  let st1960 = createBattle({seed: 1624, mode: 'experimental', teams: [[yn, allyA, allyB], [foeLow, foeBack]]}, data);
  st1960 = stepBattle(st1960, [37752, WAIT], data);
  assert.equal(st1960.fighters[1].hp, 0);
  assert.ok(st1960.fighters[0].effects.some(e => e.id === 1960 && e.spec?.op === 'lockStatUp' && e.turns >= 1),
    '1960 on KO must grant 2-turn lockStatUp');
});

// ============================================================================
// 7. #4163 逆魂·佩特菲德 觉醒 (effectIcon:1690)
// ============================================================================

test('4163 逆魂·佩特菲德 觉醒: 登场双防+1 + 战阶末无强化解异常（有强化不解）', () => {
  const pt = cleanCfg(4163, {stats: {hp: 1500, atk: 500, def: 400, spAtk: 200, spDef: 400, spd: 500}});
  const foe = dummyCfg(4995, {stats: {hp: 3000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 100}});

  let st = createBattle({seed: 1701, mode: 'experimental', fighters: [pt, foe]}, data);
  assert.equal(st.fighters[0].stages.def, 1, 'onEntry must raise def +1');
  assert.equal(st.fighters[0].stages.spDef, 1, 'onEntry must raise spDef +1');

  // With statUp present -> battlePhaseEnd must NOT clear status
  st.fighters[0].statuses.push({id: 1, turns: 3});
  st = stepBattle(st, [WAIT, WAIT], data);
  assert.equal(st.fighters[0].statuses.length, 1, 'with statUp, battlePhaseEnd must keep status');

  // Clear all statUps -> battlePhaseEnd clears status!
  st.fighters[0].stages.def = 0;
  st.fighters[0].stages.spDef = 0;
  st = stepBattle(st, [WAIT, WAIT], data);
  assert.equal(st.fighters[0].statuses.length, 0, 'without statUp, battlePhaseEnd must clear self statuses');
});

test('4163 逆魂·佩特菲德 觉醒: 能力提升被消除/吸取→100%石化；石化被免疫未触发→消敌回合+自身1/3最大体力护盾', () => {
  const pt = cleanCfg(4163, {stats: {hp: 1500, atk: 500, def: 400, spAtk: 200, spDef: 400, spd: 100}});
  // Foe 4444 (soul off) has 38383 (SE 2470 clears foe statUp)
  const foeClear = cleanCfg(4444, {soul: {mode: 'off'}, stats: {hp: 3000, atk: 300, def: 400, spAtk: 200, spDef: 400, spd: 500}});

  // Case A: foe clears Peite's def/spDef +1 -> 100% Petrify (id=9) on foe!
  let stA = createBattle({seed: 1711, mode: 'experimental', fighters: [pt, foeClear]}, data);
  stA = stepBattle(stA, [WAIT, 38383], data);
  assert.equal(stA.fighters[0].stages.def, 0);
  assert.ok(stA.fighters[1].statuses.some(s => s.id === 9), 'clearing Peite statUp must 100% Petrify(9) attacker');

  // Case B: foe is immune to Petrify -> clears foe turn effect + grants Peite 1/3 maxHp (500) shield!
  let stB = createBattle({seed: 1712, mode: 'experimental', fighters: [pt, foeClear]}, data);
  grantPlainStatusImmune(stB.fighters[1], 4);
  grantDummyTurnEffect(stB.fighters[1], 3);
  stB = stepBattle(stB, [WAIT, 38383], data);
  assert.equal(stB.fighters[1].statuses.some(s => s.id === 9), false, 'immune foe must not be Petrified');
  assert.equal(stB.fighters[1].effects.some(e => e.id === 47), false, 'fallback must clear foe turn effect');
  assert.ok(stB.events.some(e => e.text.includes('获得 500 点护盾')));
  assert.equal(stB.fighters[0].shield + stB.fighters[0].shieldLostThisRound, 500,
    'the shield granted at skillEffect absorbs the triggering hit');
});

test('4163 逆魂·佩特菲德 觉醒: 攻技后有护盾先吸盾值70%+70%石化（未石化全属性+1），再附最新能力提升总段数×30固伤', () => {
  const pt = cleanCfg(4163, {stats: {hp: 1500, atk: 450, def: 400, spAtk: 200, spDef: 400, spd: 500}});
  const foe = dummyCfg(4995, {stats: {hp: 4000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 100}});

  // Give Peite 500 shield + make foe status-immune so 70% Petrify definitely fails -> triggers all-stats +1 BEFORE totalUp*30!
  // Initial stages: def +1, spDef +1 (total 2). After all-stats +1 -> atk +1, def +2, spAtk +1, spDef +2, spd +1 (total 7 -> 7 * 30 = 210 fixed dmg)!
  // Shield drain = floor(500 * 0.7) = 350 percent dmg + 350 heal!
  let st = createBattle({seed: 1721, mode: 'experimental', fighters: [pt, foe]}, data);
  grantPlainStatusImmune(st.fighters[1], 4);
  st.fighters[0].hp = 900;
  st.fighters[0].shield = 500;
  // Use 34778 逆势裂地诀 (no extra fixed/percent dmg on turn 1 when HP=900 and foe has no boost; SE 696/1258/709)
  // Actually let's check 34774 逆魂之握 (SE 1034, 1641: when hp=900 >= 750, 1641 only heals, no extra foe dmg!)
  st = stepBattle(st, [34774, WAIT], data);

  const redDmg = st.fighters[0]._thisRoundAttackDmgDealt;
  assert.equal(st.fighters[0].stages.atk, 1, 'untriggered 70% Petrify must grant all-stats +1');
  assert.equal(st.fighters[0].stages.def, 2);
  assert.equal(st.fighters[0].stages.spDef, 2);
  // Initial stages: def +1, spDef +1 (total 2). After all-6-STAT_KEYS +1 -> total 8 stages -> 8 * 30 = 240 fixed dmg!
  // Total foe HP loss = redDmg + 350 (70% of 500 shield drain) + 240 (8 stages * 30 fixed dmg)
  assert.equal(
    4000 - st.fighters[1].hp,
    redDmg + 350 + 240,
    `must deal redDmg(${redDmg}) + shieldDrain(350) + updatedTotalStages*30(240), got ${4000 - st.fighters[1].hp}`,
  );
});

test('4163 逆魂·佩特菲德 觉醒: 核心技能 1641(逆魂之握回血+半血下等量粉伤) / 1449(石鬼守护禁疗反伤1/3) / 1617(受击100%石化否则全属性+1)', () => {
  const pt = cleanCfg(4163, {stats: {hp: 1600, atk: 500, def: 400, spAtk: 200, spDef: 400, spd: 500}});
  const foe = dummyCfg(4995, {stats: {hp: 4000, atk: 300, def: 400, spAtk: 200, spDef: 400, spd: 100}});

  // 1. 1641 (34774 逆魂之握): with statUp, heals 50% dealt; below 1/2 HP (<800) ALSO deals equal percent dmg!
  let stHiHp = createBattle({seed: 1731, mode: 'experimental', fighters: [pt, foe]}, data);
  let stLoHp = createBattle({seed: 1731, mode: 'experimental', fighters: [pt, foe]}, data);
  stHiHp.fighters[0].hp = 1000; // >= 800
  stLoHp.fighters[0].hp = 500;  // < 800
  stHiHp = stepBattle(stHiHp, [34774, WAIT], data);
  stLoHp = stepBattle(stLoHp, [34774, WAIT], data);
  const red = stLoHp.fighters[0]._thisRoundAttackDmgDealt;
  const halfDealt = Math.floor(red * 0.5);
  assert.equal(stHiHp.fighters[0].hp, 1000 + halfDealt, '1641 must heal 50% dealt');
  assert.equal(stLoHp.fighters[0].hp, 500 + halfDealt, '1641 low-HP must heal 50% dealt');
  // Peite soul adds 2*30=60 fixed dmg in both cases; stLoHp additionally deals halfDealt percent dmg!
  assert.equal(4000 - stHiHp.fighters[1].hp, red + 60, '1641 above half HP must NOT deal extra percent dmg');
  assert.equal(4000 - stLoHp.fighters[1].hp, red + halfDealt + 60, '1641 below half HP must deal extra percent dmg equal to heal');

  // 2. 1449 + 1617 (27437 石鬼守护):
  // 2a. 1449 blocks foe skill-heal & punishes foe for 1/3 of attempted heal amount as percent dmg!
  const foeHealer = cleanCfg(4444, {soul: {mode: 'off'}, stats: {hp: 2400, atk: 300, def: 400, spAtk: 200, spDef: 400, spd: 100}});
  let st1449 = createBattle({seed: 1732, mode: 'experimental', fighters: [pt, foeHealer]}, data);
  st1449.fighters[1].hp = 1200;
  st1449.fighters[1].statuses.push({id: 1, turns: 3}); // triggers 2367 1/4 maxHp (600) skill heal!
  st1449 = stepBattle(st1449, [27437, 29346], data);
  // Attempted 2367 heal = 600 -> blocked (0 heal), punish = floor(600 / 3) = 200 percent dmg!
  assert.ok(
    st1449.events.some(e => e.text?.includes('无法通过自身技能恢复体力，受到 200 点百分比伤害')),
    '1449 must block 600 skill-heal and punish foe for 1/3 (200) percent dmg',
  );
  assert.ok(st1449.fighters[1].hp < 1200, 'foe must NOT gain HP and must take punish damage');

  // 2b. 1617: when hit by attack -> 100% Petrify(9); if immune -> self all-stats +1!
  let st1617a = createBattle({seed: 1733, mode: 'experimental', fighters: [pt, foe]}, data);
  st1617a = stepBattle(st1617a, [27437, DUMMY_HIGH_ATK], data);
  assert.ok(st1617a.fighters[1].statuses.some(s => s.id === 9), '1617 on hit must 100% Petrify(9) attacker');

  let st1617b = createBattle({seed: 1734, mode: 'experimental', fighters: [pt, foe]}, data);
  grantPlainStatusImmune(st1617b.fighters[1], 4);
  st1617b = stepBattle(st1617b, [27437, DUMMY_HIGH_ATK], data);
  assert.equal(st1617b.fighters[1].statuses.some(s => s.id === 9), false);
  assert.equal(st1617b.fighters[0].stages.atk, 1, '1617 fallback on blocked Petrify must raise all stats +1');
  assert.equal(st1617b.fighters[0].stages.spDef, 2, '1617 fallback must raise spDef from 1 to 2');
  assert.equal(st1617b.fighters[0].stages.spd, 1);
});
