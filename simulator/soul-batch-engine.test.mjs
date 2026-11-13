// Batch 5: engine mechanisms (rebirth, lethal survival, no-damage turns, heal block, timed shield, forced-crit chain,
// stat-up counting, skill lockout, spirit damage formula, power edits). See docs/soul-batch-engine.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import {Worker} from 'node:worker_threads';
import {compileSoulText} from './souls/compile.mjs';
import {buildSoulCatalog} from './souls/catalog.mjs';
import {createBattle, stepBattle, cloneBattleState, battleRandom, attackStat} from './engine.mjs';
import {makeBattleRecord, replayBattleRecord} from './records.mjs';
import {validateTraits, traitApprox, HOOKS} from './traits/index.mjs';
import {analyzeStrategy, legalActions, partitionCells, compactData, assembleStrategy, mergeCells, expectedDamage} from './strategy.mjs';

const BASE = {hp: 1000, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100};
const STATUS_MOVE_PINK = {SideEffect: [29], SideEffectArg: [100]};

function makeData(moveOverrides = {}, catalog = null) {
  const moves = [1, 2, 3, 4].map(ID => ({
    ID, Name: '技能' + ID, Category: ID <= 2 ? ID : 4, Power: ID <= 2 ? 40 : 0, Type: 1, MaxPP: 40, Accuracy: 100, MustHit: 1,
    Priority: 0, CritRate: 0, SideEffect: [], SideEffectArg: [], ...(ID === 4 ? STATUS_MOVE_PINK : {}), ...(moveOverrides[ID] ?? {}),
  }));
  return {
    moves, effects: [], types: [{id: 1, en: ['normal']}], relations: [{type: 'normal', Opponent: [{type: 'normal', multiple: 1}]}],
    monsters: [1, 2].map(ID => ({ID, DefName: '精灵' + ID, Type: 1, stats: BASE, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: []})),
    soulCatalog: catalog,
  };
}

// side 0 is faster by default. `souls` are description strings compiled through the real catalog; `traits` are raw nodes.
function lab({souls = [null, null], traits = [null, null], stats = [{}, {}], hp = [null, null], moves = {}, seed = 1, boss, spd = [150, 100], maxRounds = 12} = {}) {
  const rows = souls.map((tips, i) => tips && {Id: 9001 + i, petId: [i + 1], tips});
  const catalog = buildSoulCatalog(rows.filter(Boolean), []);
  for (const def of catalog.definitions) assert.equal(def.support, 'model', `${def.description}: ${def.reason}`);
  const data = makeData(moves, catalog);
  const fighters = [0, 1].map(i => ({
    monsterId: i + 1, moveIds: [1, 2, 3, 4], stats: {...BASE, spd: spd[i], ...stats[i]},
    ...(souls[i] ? {soul: {mode: 'model', id: `effectIcon:${9001 + i}`}} : {}),
    ...(traits[i] ? {traits: traits[i]} : {}),
  }));
  const initial = {seed, maxRounds, fighters, ...(boss != null ? {boss} : {})};
  const state = createBattle(initial, data);
  hp.forEach((value, i) => { if (value != null) state.fighters[i].hp = value; });
  return {data, initial, state};
}
const texts = state => state.events.map(e => e.text);
const REBIRTH_TEXT = '100%重生一次,重生时清除敌我双方的能力上升和下降状态';
const hasLog = (state, part) => texts(state).some(t => t.includes(part));

// ---------------------------------------------------------------------------------------------------------------
// Grammar
// ---------------------------------------------------------------------------------------------------------------
const UNLOCKED = [
  ['受到致死攻击时50%概率重生，重生同时清除双方能力提升、下降状态', 'rebirth-on-ko'],
  ['100%重生一次，重生时清除敌我双方的能力上升和下降状态', 'rebirth-on-ko'],
  ['100%重生一次,重生时清除敌我双方的能力上升和下降状态,重生后2回合内所有技能威力提升50%', 'rebirth-on-ko'],
  ['受到致死攻击时若对手体力不足1/4残留1点体力（boss无效）', 'survive-lethal-hit'],
  ['出战时，若首回合受到致命伤害则保留1点体力', 'survive-lethal-hit'],
  ['若回合内没有受到伤害，则恢复100点体力', 'no-damage-this-turn'],
  ['若本回合没有受到伤害，则下回合受到的伤害减少100点', 'no-damage-this-turn'],
  ['首次出场时带有能抵挡150点伤害的护盾，该护盾持续3回合。', 'timed-shield'],
  ['登场后,第一次攻击必定致命一击;若攻击技能未造成致命一击或未造成伤害则下回合必定致命一击;', 'forced-crit-chain'],
  ['自身每处于一种能力提升状态则附加50点固定伤害,若未触发则每回合{吸取}对手200点{体力}', 'stat-up-count-scaling'],
  ['若每回合对手先出手，则50%使对手技能失效 （boss无效）', 'skill-disable'],
  ['若对手处于烧伤状态，则对手释放的所有属性技能失效', 'skill-disable'],
  ['5%概率令对手属性技能失效', 'skill-disable'],
  ['造成伤害的30%恢复自身体力;50%概率使对手的属性技能失效（boss无效）', 'skill-disable'],
  ['在战斗中 攻击和特攻等于其中较高的一项；|登场3回合内无视对手的防御和特防能力提升状态', 'spirit-damage-formula'],
  ['在战斗中 攻击和特攻等于其中较高的一项', 'spirit-damage-formula'],
  ['回合开始时,若对方血量高于自身,则本回合内自身技能威力提升30%,对方技能威力下降20%(BOSS无效)', 'power-modifier'],
  // Synthetic variants of the same grammar (no catalog entry has these exact words).
  ['先出手时对手本回合无法通过自身技能恢复自身体力（boss无效）', 'heal-block'],
  ['攻击技能随机附加15~35点威力', 'power-modifier'],
  ['首次上场,对手当回合技能失效', 'skill-disable'],
  ['登场时获得80点护罩，持续2回合', 'timed-shield'],
  ['受到致命伤害时有2次机会残留1点体力', 'survive-lethal-hit'],
  ['受到致命伤害时保留1点体力', 'survive-lethal-hit'],
];

test('batch-5 grammar compiles to parameterised, validated rules carrying explicit conventions', () => {
  for (const [text, family] of UNLOCKED) {
    const out = compileSoulText(text);
    assert.equal(out.supported, true, text);
    assert.ok(out.families.includes(family), `${text} -> ${out.families}`);
    assert.ok(out.assumptions.length > 0, `${text} must carry its conventions (support: model)`);
    validateTraits(out.rules);
    assert.deepEqual(JSON.parse(JSON.stringify(out.rules)), out.rules);
  }
  assert.equal(compileSoulText('30%概率重生').supported, false); // only the documented wordings; no silent paraphrase
  assert.equal(compileSoulText('受到致死攻击时25%概率重生，重生同时清除双方能力提升、下降状态').rules[0].actions[0].chancePercent, 25);
  assert.equal(compileSoulText('先出手时对手本回合无法通过自身技能恢复自身体力').rules[0].if[0].value, true);
  assert.equal(compileSoulText('受到致命伤害时有3次机会残留1点体力').rules[0].n, 3);
  assert.equal(compileSoulText('若本回合没有受到伤害，则下回合受到的伤害减少37点').rules[0].then[0].actions[0].n, 37);
  assert.equal(compileSoulText('自身每处于一种能力提升状态则附加7点固定伤害,若未触发则每回合吸取对手9点体力').rules[0].perStat, 7);
});

test('BOSS qualifiers are applied clause-locally to the new rules', () => {
  const survive = compileSoulText('受到致死攻击时若对手体力不足1/4残留1点体力（boss无效）');
  assert.deepEqual(survive.rules[0].if, [{op: 'affectedBoss', value: 0}]);
  const mixed = compileSoulText('造成伤害的30%恢复自身体力;50%概率使对手的属性技能失效（boss无效）');
  assert.equal(mixed.rules.length, 2);
  assert.equal(mixed.rules[0].op, 'heal'); // heal clause keeps working against BOSS
  assert.equal(mixed.rules[1].if[0].op, 'affectedBoss');
});

test('keywords stay gated unless a whole clause is modelled; teammate revival and glory-energy layers remain unsupported', () => {
  const still = [
    '自身被击败后有50%概率随机复活出战背包内已被击败的1只精灵（无法复活重生之翼，boss有效）',
    '自身可以储存最多5层神耀能量，神耀能量的层数越多，获得的效果越多',
    '九尾重生',
    '重生后2回合内所有技能威力提升50%',
    '100%重生两次,重生时清除敌我双方的能力上升和下降状态',
    '受到致命伤害时有1次机会残留2点体力',
    '首次上场,对手当回合技能失效并翻转对手能力提升状态（BOSS无效）',
    '攻击技能随机附加15~35点威力;若对对手造成伤害超过250,则2回合内免疫并反弹异常状态(当回合生效)',
    '登场后,第一次攻击必定致命一击;若攻击技能未造成致命一击则下回合必定致命一击;',
  ];
  for (const text of still) assert.equal(compileSoulText(text).supported, false, text);
  // Existing batches are untouched: gated words outside an engine clause are still refused.
  for (const text of ['首次登场时攻击+1', '下回合攻击+1', '当回合免疫异常状态', '回合内攻击+1', '组合加成：攻击+1', '获得5层护盾'])
    assert.equal(compileSoulText(text).supported, false, text);
});

test('catalog marks every batch-5 entry as model with its conventions and keeps the rest unsupported', () => {
  const rows = UNLOCKED.map(([tips], i) => ({Id: 9100 + i, petId: [900 + i], tips}));
  const catalog = buildSoulCatalog(rows, []);
  for (const def of catalog.definitions) {
    assert.equal(def.support, 'model', def.description);
    assert.ok(def.assumptions.length > 0);
    assert.equal(def.calibrated, false);
  }
});

// ---------------------------------------------------------------------------------------------------------------
// Rebirth
// ---------------------------------------------------------------------------------------------------------------
test('rebirth restores full HP once, clears both sides stat stages, keeps statuses and ends the battle on the second fall', () => {
  const x = lab({souls: [null, REBIRTH_TEXT], hp: [null, 1]});
  x.state.fighters[0].stages.atk = 2; x.state.fighters[0].stages.spd = -1;
  x.state.fighters[1].stages.def = 3; x.state.fighters[1].statuses = [{id: 5, turns: 3}];
  x.state.fighters[1].stages.spDef = -2;
  const next = stepBattle(x.state, [1, 3], x.data);
  assert.equal(next.result, null);
  assert.equal(next.fighters[1].hp, 1000);
  for (const f of next.fighters) assert.ok(Object.values(f.stages).every(v => v === 0));
  assert.equal(next.fighters[1].statuses.length, 1); // statuses are outside the documented clearing
  assert.ok(hasLog(next, '重生'));
  next.fighters[1].hp = 1;
  const second = stepBattle(next, [1, 3], x.data);
  assert.equal(second.fighters[1].hp, 0);
  assert.equal(second.result, 'A');
});

test('probabilistic rebirth uses the battle rng: same seed same outcome, about the stated rate, nothing consumed on failure', () => {
  let reborn = 0;
  for (let seed = 1; seed <= 300; seed++) {
    const x = lab({souls: [null, '受到致死攻击时50%概率重生，重生同时清除双方能力提升、下降状态'], hp: [null, 1], seed});
    const a = stepBattle(x.state, [1, 3], x.data);
    assert.deepEqual(a, stepBattle(x.state, [1, 3], x.data));
    if (a.result === null) reborn++; else assert.equal(a.result, 'A');
  }
  assert.ok(reborn > 110 && reborn < 190, String(reborn));
});

test('skill endure (68) and shields resolve before rebirth; recoil death and multi-hit interact predictably', () => {
  const endure = lab({souls: [null, REBIRTH_TEXT], hp: [null, 5]});
  endure.state.fighters[1].effects = [{id: 68, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'self', spec: {op: 'incoming', endure: true}}];
  const kept = stepBattle(endure.state, [1, 3], endure.data);
  assert.equal(kept.fighters[1].hp, 1); assert.ok(!hasLog(kept, '重生'));
  const shielded = lab({souls: [null, REBIRTH_TEXT], hp: [null, 5]});
  shielded.state.fighters[1].shield = 9999;
  const absorbed = stepBattle(shielded.state, [1, 3], shielded.data);
  assert.equal(absorbed.fighters[1].hp, 5); assert.ok(!hasLog(absorbed, '重生'));
  // The attacker's own recoil death can also be reborn (any lethal source).
  const recoil = lab({souls: [REBIRTH_TEXT, null], hp: [1, null], moves: {1: {SideEffect: [6], SideEffectArg: [1]}}});
  const survived = stepBattle(recoil.state, [1, 3], recoil.data);
  assert.equal(survived.result, null); assert.equal(survived.fighters[0].hp, 1000);
  // Status damage is a lethal source too (any source triggers rebirth).
  const dot = lab({souls: [null, REBIRTH_TEXT], hp: [null, 1]});
  dot.state.fighters[1].statuses = [{id: 3, turns: 3}];
  const burned = stepBattle(dot.state, [3, 3], dot.data);
  assert.equal(burned.result, null); assert.ok(burned.fighters[1].hp > 900);
  // Multi-hit: the remaining hits do not land on the reborn target.
  const multi = lab({souls: [null, REBIRTH_TEXT], hp: [null, 1], moves: {1: {AtkNum: 3}}});
  const m = stepBattle(multi.state, [1, 3], multi.data);
  assert.equal(m.fighters[1].hp, 1000);
  assert.equal(texts(m).filter(t => t.includes('段）')).length, 1);
});

test('rebirth ignores BOSS mode unless the clause says so', () => {
  const plain = lab({souls: [null, REBIRTH_TEXT], hp: [null, 1], boss: 1});
  assert.equal(stepBattle(plain.state, [1, 3], plain.data).result, null);
  const gated = lab({souls: [null, REBIRTH_TEXT + '（BOSS无效）'], hp: [null, 1], boss: 1});
  assert.equal(stepBattle(gated.state, [1, 3], gated.data).result, 'A');
  const off = lab({souls: [null, REBIRTH_TEXT + '（BOSS无效）'], hp: [null, 1], boss: 0});
  assert.equal(stepBattle(off.state, [1, 3], off.data).result, null);
});

test('rebirth power window: the rebirth round\'s remainder is plain; the next 2 full rounds get 50 percent more power', () => {
  // #34: reborn before acting in that round → that action is unboosted (REBIRTH_POWER_ASSUMPTION).
  const early = lab({souls: [null, '100%重生一次,重生时清除敌我双方的能力上升和下降状态,重生后2回合内所有技能威力提升50%'], hp: [null, 1], seed: 3});
  const control = cloneBattleState(early.state);
  control.fighters[1].traits = undefined; control.fighters[1].traitState = undefined;
  const reborn = stepBattle(early.state, [1, 1], early.data); // A (faster) kills B; B is reborn and still attacks this round
  assert.equal(reborn.result, null);
  control.fighters[1].hp = 1000;
  const plain = stepBattle(control, [1, 1], early.data);
  const lossA = st => 1000 - st.fighters[0].hp;
  assert.ok(lossA(reborn) > 0);
  assert.equal(lossA(reborn), lossA(plain), 'rebirth-round attack is not boosted');
  // The next round is boosted.
  const next = stepBattle(reborn, [3, 1], early.data), nextPlain = stepBattle(plain, [3, 1], early.data);
  assert.ok(reborn.fighters[0].hp - next.fighters[0].hp > (plain.fighters[0].hp - nextPlain.fighters[0].hp) * 1.3);
});

test('rebirth power window: three rounds counting from the fall, 50 percent more power then back to normal', () => {
  const x = lab({souls: [null, '100%重生一次,重生时清除敌我双方的能力上升和下降状态,重生后2回合内所有技能威力提升50%'], hp: [null, 1], seed: 3});
  let state = stepBattle(x.state, [3, 3], x.data); // A waits with a status move; B is not hurt: no rebirth yet
  assert.equal(state.fighters[1].hp, 1);
  state = stepBattle(state, [1, 3], x.data); // A kills B, B is reborn
  assert.equal(state.result, null);
  const ratios = [];
  for (let round = 0; round < 3; round++) { // rebirth round (remainder) + 2 full rounds: the third full round here is plain
    const control = cloneBattleState(state);
    control.fighters[1].traits = undefined; control.fighters[1].traitState = undefined;
    const withWindow = stepBattle(state, [3, 1], x.data);
    const without = stepBattle(control, [3, 1], x.data);
    ratios.push([1000 - withWindow.fighters[0].hp, 1000 - without.fighters[0].hp]);
    state = withWindow; state.fighters[0].hp = 1000;
  }
  assert.ok(ratios[0][0] > ratios[0][1] * 1.3, JSON.stringify(ratios));
  assert.ok(ratios[1][0] > ratios[1][1] * 1.3, JSON.stringify(ratios));
  assert.equal(ratios[2][0], ratios[2][1], JSON.stringify(ratios));
});

// ---------------------------------------------------------------------------------------------------------------
// Survive lethal
// ---------------------------------------------------------------------------------------------------------------
test('lethal survival leaves 1 HP after shields and skill endure; counted wording limits the number of saves', () => {
  const once = lab({souls: [null, '受到致命伤害时有1次机会残留1点体力'], hp: [null, 20]});
  // Parsing uses the exact catalog wording; this synthetic count wording is validated through the node form too.
  const saved = stepBattle(once.state, [1, 3], once.data);
  assert.equal(saved.fighters[1].hp, 1); assert.equal(saved.result, null); assert.ok(hasLog(saved, '保留 1 点体力'));
  const dead = stepBattle(saved, [1, 3], once.data);
  assert.equal(dead.fighters[1].hp, 0); assert.equal(dead.result, 'A');
  // Shield absorbs some, remainder is still lethal -> saved. Full absorption -> no trigger and no charge used.
  const partial = lab({souls: [null, '受到致命伤害时有1次机会残留1点体力'], hp: [null, 20]});
  partial.state.fighters[1].shield = 10;
  assert.equal(stepBattle(partial.state, [1, 3], partial.data).fighters[1].hp, 1);
  const full = lab({souls: [null, '受到致命伤害时有1次机会残留1点体力'], hp: [null, 20]});
  full.state.fighters[1].shield = 9999;
  const kept = stepBattle(full.state, [1, 3], full.data);
  assert.equal(kept.fighters[1].hp, 20); assert.ok(!hasLog(kept, '保留'));
  const after = stepBattle({...kept, fighters: kept.fighters.map((f, i) => i === 1 ? {...f, shield: 0} : f)}, [1, 3], full.data);
  assert.equal(after.fighters[1].hp, 1); // the charge was still available
});

test('lethal survival does not stop fixed damage, recoil or status damage; a deeper skill endure is respected', () => {
  const dot = lab({souls: [null, '受到致命伤害时有1次机会残留1点体力'], hp: [null, 1]});
  dot.state.fighters[1].statuses = [{id: 3, turns: 3}];
  assert.equal(stepBattle(dot.state, [3, 3], dot.data).fighters[1].hp, 0);
  const pink = lab({souls: [null, '受到致命伤害时有1次机会残留1点体力'], hp: [null, 50]});
  assert.equal(stepBattle(pink.state, [4, 3], pink.data).fighters[1].hp, 0);
  const deeper = lab({souls: [null, '受到致命伤害时有1次机会残留1点体力'], hp: [null, 50]});
  deeper.state.fighters[1].effects = [{id: 506, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'self', spec: {op: 'incoming', endure: 30}}];
  const out = stepBattle(deeper.state, [1, 3], deeper.data);
  assert.equal(out.fighters[1].hp, 30);
});

// 2026-11-05: multi-hit is one damage formula ×N (official note L99), resolved as one strike.
test('survival treats a multi-hit attack as one strike (unlimited and counted both save it once)', () => {
  const unlimited = lab({souls: [null, '受到致死攻击时若对手体力不足1/4残留1点体力'], hp: [150, 20], moves: {1: {AtkNum: 3}}});
  const a = stepBattle(unlimited.state, [1, 3], unlimited.data);
  assert.equal(a.fighters[1].hp, 1); assert.equal(a.result, null);
  assert.equal(texts(a).filter(t => t.includes('保留 1 点体力')).length, 1);
  const healthy = lab({souls: [null, '受到致死攻击时若对手体力不足1/4残留1点体力'], hp: [900, 20]});
  assert.equal(stepBattle(healthy.state, [1, 3], healthy.data).fighters[1].hp, 0); // foe not below a quarter
  const bossOff = lab({souls: [null, '受到致死攻击时若对手体力不足1/4残留1点体力（boss无效）'], hp: [150, 20], boss: 1});
  assert.equal(stepBattle(bossOff.state, [1, 3], bossOff.data).fighters[1].hp, 0);
  const counted = lab({souls: [null, '受到致命伤害时有1次机会残留1点体力'], hp: [null, 20], moves: {1: {AtkNum: 3}}});
  assert.equal(stepBattle(counted.state, [1, 3], counted.data).fighters[1].hp, 1);
});

test('first-turn survival only protects round one', () => {
  const x = lab({souls: [null, '出战时，若首回合受到致命伤害则保留1点体力'], hp: [null, 20]});
  assert.equal(stepBattle(x.state, [1, 3], x.data).fighters[1].hp, 1);
  const late = lab({souls: [null, '出战时，若首回合受到致命伤害则保留1点体力'], hp: [null, 5000]});
  late.state.fighters[1].maxHp = 5000;
  let state = stepBattle(late.state, [3, 3], late.data);
  state.fighters[1].hp = 20;
  assert.equal(stepBattle(state, [1, 3], late.data).fighters[1].hp, 0);
});

// ---------------------------------------------------------------------------------------------------------------
// No-damage turns
// ---------------------------------------------------------------------------------------------------------------
test('an undamaged round heals at turn end; any HP loss (attack, fixed, status) cancels it; a fully absorbed hit does not count', () => {
  const text = '若回合内没有受到伤害，则恢复100点体力';
  const calm = lab({souls: [null, text], hp: [null, 500]});
  assert.equal(stepBattle(calm.state, [3, 3], calm.data).fighters[1].hp, 600);
  const hit = lab({souls: [null, text], hp: [null, 500]});
  const struck = stepBattle(hit.state, [1, 3], hit.data);
  assert.ok(struck.fighters[1].hp < 500);
  const pink = lab({souls: [null, text], hp: [null, 500]});
  assert.equal(stepBattle(pink.state, [4, 3], pink.data).fighters[1].hp, 400);
  const shield = lab({souls: [null, text], hp: [null, 500]});
  shield.state.fighters[1].shield = 9999;
  assert.equal(stepBattle(shield.state, [1, 3], shield.data).fighters[1].hp, 600);
  const poison = lab({souls: [null, text], hp: [null, 500]});
  poison.state.fighters[1].statuses = [{id: 3, turns: 3}];
  assert.ok(stepBattle(poison.state, [3, 3], poison.data).fighters[1].hp < 500);
  // The mark is per round: damage in round 1 does not block round 2's heal.
  const later = stepBattle(hit.state, [1, 3], hit.data);
  later.fighters[1].hp = 500;
  assert.equal(stepBattle(later, [3, 3], hit.data).fighters[1].hp, 600);
});

test('flat damage reduction arms next round after an undamaged round and re-arms while rounds stay undamaged', () => {
  const text = '若本回合没有受到伤害，则下回合受到的伤害减少100点';
  const x = lab({souls: [null, text], stats: [{atk: 400}, {}]});
  const damageOf = (state, action, data) => 1000 - stepBattle(state, action, data).fighters[1].hp;
  const control = lab({stats: [{atk: 400}, {}]});
  const base = damageOf(control.state, [1, 3], control.data);
  assert.ok(base > 150);
  assert.equal(damageOf(x.state, [1, 3], x.data), base); // round 1 is unprotected: the condition is evaluated at its end
  const calm = stepBattle(x.state, [3, 3], x.data); // undamaged round arms round 2
  const armed = stepBattle(calm, [1, 3], x.data);
  const ref = lab({stats: [{atk: 400}, {}]}); const refCalm = stepBattle(ref.state, [3, 3], ref.data);
  const unarmed = stepBattle(refCalm, [1, 3], ref.data);
  assert.equal(1000 - armed.fighters[1].hp, 1000 - unarmed.fighters[1].hp - 100);
  // Round 2 was damaged: round 3 is not protected.
  const third = stepBattle(armed, [1, 3], x.data), thirdRef = stepBattle(unarmed, [1, 3], ref.data);
  assert.equal(third.fighters[1].hp - armed.fighters[1].hp, thirdRef.fighters[1].hp - unarmed.fighters[1].hp);
  // Multi-hit: one strike ×N, so the flat reduction applies once to the total (2026-11-05, official note L99).
  const multi = lab({souls: [null, text], stats: [{atk: 400}, {}], moves: {1: {AtkNum: 2}}});
  const mCalm = stepBattle(multi.state, [3, 3], multi.data);
  const mRef = lab({stats: [{atk: 400}, {}], moves: {1: {AtkNum: 2}}}); const mRefCalm = stepBattle(mRef.state, [3, 3], mRef.data);
  const mHit = stepBattle(mCalm, [1, 3], multi.data), mRefHit = stepBattle(mRefCalm, [1, 3], mRef.data);
  assert.equal(1000 - mHit.fighters[1].hp, 1000 - mRefHit.fighters[1].hp - 100);
});

// ---------------------------------------------------------------------------------------------------------------
// Heal block
// ---------------------------------------------------------------------------------------------------------------
test('heal block stops the foe skill healing for the rest of the round only', () => {
  const heal = {3: {SideEffect: [43], SideEffectArg: [2]}};
  const text = '先出手时对手本回合无法通过自身技能恢复自身体力（boss无效）';
  const x = lab({souls: [text, null], hp: [null, 400], moves: heal});
  const blocked = stepBattle(x.state, [3, 3], x.data);
  assert.equal(blocked.fighters[1].hp, 400); assert.ok(hasLog(blocked, '无法通过技能恢复体力'));
  // Next round A drinks a potion (no skill, so no new block): B heals again.
  const free = stepBattle(blocked, [{type: 'item', item: 'hp'}, 3], x.data);
  assert.equal(free.fighters[1].hp, 900);
  // Slower holder does not trigger "先出手".
  const slow = lab({souls: [text, null], hp: [null, 400], moves: heal, spd: [50, 100]});
  assert.equal(stepBattle(slow.state, [3, 3], slow.data).fighters[1].hp, 900);
  // BOSS-excluded clause, and potions / soul healing are outside the block.
  const boss = lab({souls: [text, null], hp: [null, 400], moves: heal, boss: 1});
  assert.equal(stepBattle(boss.state, [3, 3], boss.data).fighters[1].hp, 900);
  const potion = lab({souls: [text, null], hp: [null, 400], moves: heal});
  assert.equal(stepBattle(potion.state, [3, {type: 'item', item: 'hp'}], potion.data).fighters[1].hp, 650);
  const soulHeal = lab({souls: [text, null], traits: [null, [{hook: 'turnEnd', op: 'heal', flat: 50}]], hp: [null, 400], moves: heal});
  assert.equal(stepBattle(soulHeal.state, [3, 3], soulHeal.data).fighters[1].hp, 450);
  // Lifesteal skills (effect 1) are skill healing too: the blocked holder-foe gains nothing.
  const drain = lab({souls: [text, null], hp: [null, 400], moves: {1: {SideEffect: [1], SideEffectArg: []}}});
  const dr = stepBattle(drain.state, [3, 1], drain.data);
  const unblocked = lab({hp: [null, 400], moves: {1: {SideEffect: [1], SideEffectArg: []}}});
  const fr = stepBattle(unblocked.state, [3, 1], unblocked.data);
  assert.ok(fr.fighters[1].hp > dr.fighters[1].hp);
});

// ---------------------------------------------------------------------------------------------------------------
// Timed shield
// ---------------------------------------------------------------------------------------------------------------
test('a timed shield lasts exactly N rounds, absorbs while it lasts and never refills what was broken', () => {
  const x = lab({souls: ['首次出场时带有能抵挡150点伤害的护盾，该护盾持续3回合。', null]});
  assert.equal(x.state.fighters[0].shield, 150);
  const r1 = stepBattle(x.state, [3, 3], x.data); assert.equal(r1.fighters[0].shield, 150);
  const r2 = stepBattle(r1, [3, 3], x.data); assert.equal(r2.fighters[0].shield, 150);
  const r3 = stepBattle(r2, [3, 3], x.data); assert.equal(r3.fighters[0].shield, 0);
  assert.equal(Object.keys(r3.fighters[0].traitState ?? {}).filter(k => k.startsWith('tshield')).length, 0);
  // Broken early: nothing comes back, and expiry removes only what is left.
  const hit = stepBattle(x.state, [3, 1], x.data);
  assert.ok(hit.fighters[0].shield < 150);
  assert.equal(hit.fighters[0].hp, 1000);
  // Other shield sources in the pool survive expiry.
  const pool = lab({souls: ['首次出场时带有能抵挡150点伤害的护盾，该护盾持续3回合。', null]});
  pool.state.fighters[0].shield += 100;
  let s = pool.state; for (let i = 0; i < 3; i++) s = stepBattle(s, [3, 3], pool.data);
  assert.equal(s.fighters[0].shield, 100);
  // Barrier variant and hooked grant: counts from the round it is gained.
  const barrier = lab({souls: ['回合开始时获得80点护罩，持续2回合', null]});
  const b1 = stepBattle(barrier.state, [3, 3], barrier.data), b2 = stepBattle(b1, [3, 3], barrier.data);
  assert.equal(b1.fighters[0].barrier > 0, true); assert.equal(b2.fighters[0].barrier > 0, true);
  const b3 = stepBattle(b2, [3, 3], barrier.data);
  assert.equal(b3.fighters[0].barrier, 80); // re-granted every turn start by the hook, the old one expired
});

// ---------------------------------------------------------------------------------------------------------------
// Forced crit chain
// ---------------------------------------------------------------------------------------------------------------
test('first attack always crits; a crit that deals damage ends the chain, a non-damaging attack re-arms it', () => {
  const text = '登场后,第一次攻击必定致命一击;若攻击技能未造成致命一击或未造成伤害则下回合必定致命一击;';
  let secondCrits = 0;
  for (let seed = 1; seed <= 60; seed++) {
    const x = lab({souls: [text, null], seed});
    const first = stepBattle(x.state, [1, 3], x.data);
    assert.ok(hasLog(first, '打出致命一击'), `seed ${seed}`);
    const second = stepBattle(first, [1, 3], x.data);
    if (texts(second).slice(first.events.length).some(t => t.includes('打出致命一击'))) secondCrits++;
  }
  assert.ok(secondCrits < 20, String(secondCrits)); // natural 1/16 only
  // An attack that does no damage keeps the chain: attack immunity on the foe.
  for (let seed = 1; seed <= 20; seed++) {
    const x = lab({souls: [text, null], seed});
    x.state.fighters[1].attackImmuneHits = 1;
    const first = stepBattle(x.state, [1, 3], x.data);
    assert.equal(first.fighters[1].hp, 1000);
    const second = stepBattle(first, [1, 3], x.data);
    assert.ok(texts(second).slice(first.events.length).some(t => t.includes('打出致命一击')), `seed ${seed}`);
  }
  // Status moves and misses neither consume nor arm; the first real attack still crits.
  const wait = lab({souls: [text, null], seed: 5});
  const calm = stepBattle(wait.state, [3, 3], wait.data);
  assert.ok(hasLog(stepBattle(calm, [1, 3], wait.data), '打出致命一击'));
  const miss = lab({souls: [text, null], seed: 5, moves: {1: {MustHit: 0, Accuracy: 0}}});
  const missed = stepBattle(miss.state, [1, 3], miss.data);
  miss.data.moves[0].Accuracy = 100; miss.data.moves[0].MustHit = 1;
  assert.ok(texts(stepBattle(missed, [1, 3], miss.data)).some(t => t.includes('打出致命一击')));
  // Multi-hit: one crit check for the whole ×N strike (2026-11-05, official note L99).
  const multi = lab({souls: [text, null], seed: 9, moves: {1: {AtkNum: 3}}});
  assert.equal(texts(stepBattle(multi.state, [1, 3], multi.data)).filter(t => t.includes('打出致命一击')).length, 1);
});

// ---------------------------------------------------------------------------------------------------------------
// Stat-up counting
// ---------------------------------------------------------------------------------------------------------------
test('fixed damage scales with the number of boosted stats; with none, the turn-end drain applies instead', () => {
  const text = '自身每处于一种能力提升状态则附加50点固定伤害,若未触发则每回合{吸取}对手200点{体力}';
  const base = lab({souls: [text, null], hp: [500, null]});
  const plain = lab({stats: [{}, {}]});
  const drain = stepBattle(base.state, [3, 3], base.data);
  assert.equal(drain.fighters[1].hp, 800); assert.equal(drain.fighters[0].hp, 700);
  const boosted = lab({souls: [text, null], hp: [500, null]});
  Object.assign(boosted.state.fighters[0].stages, {atk: 1, spd: 2, def: -1, accuracy: 1});
  const ref = lab({});
  const hit = stepBattle(boosted.state, [1, 3], boosted.data);
  const refHit = stepBattle(ref.state, [1, 3], ref.data);
  // Three boosted kinds (atk, spd, accuracy): 150 extra fixed damage; stage-boosted atk changes the red part, so compare via the log.
  assert.ok(texts(hit).some(t => t.includes('受到特性造成的 150 点伤害')), texts(hit).join('|'));
  assert.equal(hit.fighters[0].hp, 500); // boosted: no drain heal
  assert.ok(refHit.fighters[1].hp > 0 && plain.state);
  // Barrier absorbs fixed damage; shield does not.
  const barrier = lab({souls: [text, null]});
  barrier.state.fighters[0].stages.atk = 1; barrier.state.fighters[1].barrier = 30; barrier.state.fighters[1].shield = 0;
  const b = stepBattle(barrier.state, [3, 3], barrier.data);
  assert.equal(b.fighters[1].barrier, 30); // status move: afterAttack does not run, and boosted: no drain
  const bh = stepBattle(barrier.state, [1, 3], barrier.data);
  assert.ok(texts(bh).some(t => t.includes('受到特性造成的 20 点伤害'))); assert.equal(bh.fighters[1].barrier, 0);
});

// ---------------------------------------------------------------------------------------------------------------
// Skill lockout
// ---------------------------------------------------------------------------------------------------------------
test('opponent-first lockout voids every skill the foe uses, at the stated rate, after PP is paid', () => {
  const sure = lab({souls: [null, '若每回合对手先出手，则100%使对手技能失效'], hp: [null, null]});
  const voided = stepBattle(sure.state, [1, 1], sure.data);
  assert.equal(voided.fighters[1].hp, 1000); assert.ok(hasLog(voided, '因对手魂印失效'));
  assert.equal(voided.fighters[0].moves[0].pp, 39); // PP is paid
  assert.ok(voided.fighters[1].hp === 1000 && voided.fighters[0].hp < 1000);
  // Attack skills too, not only attribute skills; the holder itself is unaffected.
  const status = stepBattle(sure.state, [4, 4], sure.data);
  assert.equal(status.fighters[1].hp, 1000); // A's status move is voided
  assert.equal(status.fighters[0].hp, 900); // the holder's own status move lands
  // Holder faster: the condition (foe moved first) is false.
  const fast = lab({souls: [null, '若每回合对手先出手，则100%使对手技能失效'], spd: [50, 100]});
  assert.ok(stepBattle(fast.state, [1, 1], fast.data).fighters[1].hp < 1000);
  // 50 percent rate, BOSS exclusion, determinism.
  let hits = 0;
  for (let seed = 1; seed <= 300; seed++) {
    const x = lab({souls: [null, '若每回合对手先出手，则50%使对手技能失效 （boss无效）'], seed});
    const out = stepBattle(x.state, [1, 3], x.data);
    assert.deepEqual(out, stepBattle(x.state, [1, 3], x.data));
    if (out.fighters[1].hp < 1000) hits++;
  }
  assert.ok(hits > 110 && hits < 190, String(hits));
  const boss = lab({souls: [null, '若每回合对手先出手，则50%使对手技能失效 （boss无效）'], boss: 1});
  assert.ok(stepBattle(boss.state, [1, 3], boss.data).fighters[1].hp < 1000);
});

test('status-skill lockout depends on the foe state and leaves attack skills alone', () => {
  const x = lab({souls: [null, '若对手处于烧伤状态，则对手释放的所有属性技能失效']});
  x.state.fighters[0].statuses = [{id: 3, turns: 3}];
  const blocked = stepBattle(x.state, [4, 3], x.data);
  assert.equal(blocked.fighters[1].hp, 1000);
  const attack = stepBattle(x.state, [1, 3], x.data);
  assert.ok(attack.fighters[1].hp < 1000);
  const healthy = lab({souls: [null, '若对手处于烧伤状态，则对手释放的所有属性技能失效']});
  assert.equal(stepBattle(healthy.state, [4, 3], healthy.data).fighters[1].hp, 900);
  const chance = lab({souls: [null, '100%概率令对手属性技能失效']});
  assert.equal(stepBattle(chance.state, [4, 3], chance.data).fighters[1].hp, 1000);
  assert.ok(stepBattle(chance.state, [1, 3], chance.data).fighters[1].hp < 1000);
  // Order of effects: a voided status move does not trigger its on-use side effects (e.g. effect 29 damage above).
  const first = lab({souls: [null, '首次上场,对手当回合技能失效']});
  const r1 = stepBattle(first.state, [1, 3], first.data);
  assert.equal(r1.fighters[1].hp, 1000);
  assert.ok(stepBattle(r1, [1, 3], first.data).fighters[1].hp < 1000);
});

// ---------------------------------------------------------------------------------------------------------------
// Spirit damage formula
// ---------------------------------------------------------------------------------------------------------------
test('attack and special attack both use the higher panel stat; stages stay per stat and the planner mirrors it', () => {
  const soul = lab({souls: [('在战斗中 攻击和特攻等于其中较高的一项'), null], stats: [{atk: 100, spAtk: 300}, {}]});
  const panel = lab({stats: [{atk: 300, spAtk: 300}, {}]});
  for (const move of [1, 2]) {
    assert.equal(stepBattle(soul.state, [move, 3], soul.data).fighters[1].hp, stepBattle(panel.state, [move, 3], panel.data).fighters[1].hp);
  }
  soul.state.fighters[0].stages.atk = 2; panel.state.fighters[0].stages.atk = 2;
  assert.equal(stepBattle(soul.state, [1, 3], soul.data).fighters[1].hp, stepBattle(panel.state, [1, 3], panel.data).fighters[1].hp);
  assert.equal(attackStat(soul.state.fighters[0], 'atk', soul.state.fighters[1]), 300 * 2);
  // Planner mirror: expectedDamage reads the same attackStat.
  const plain = lab({stats: [{atk: 100, spAtk: 300}, {}]});
  const planned = expectedDamage(soul.state.fighters[0], soul.state.fighters[1], soul.data.moves[1], soul.data, soul.state);
  const unplanned = expectedDamage(plain.state.fighters[0], plain.state.fighters[1], plain.data.moves[0], plain.data, plain.state);
  assert.ok(planned.strikeDamage > unplanned.strikeDamage * 2);
});

test('ignoring foe defence boosts holds for the entry window only and never ignores drops', () => {
  const text = '登场3回合内无视对手的防御和特防能力提升状态';
  const x = lab({souls: [text, null]});
  x.state.fighters[1].stages.def = 6;
  const control = lab({});
  const expected = stepBattle(control.state, [1, 3], control.data).fighters[1].hp;
  let state = x.state;
  for (let round = 1; round <= 3; round++) {
    state.fighters[1].stages.def = 6; // a previous crit may have cleared the boost
    const next = stepBattle(state, [1, 3], x.data);
    const base = cloneBattleState(state); base.fighters[1].stages.def = 0;
    assert.equal(next.fighters[1].hp, stepBattle(base, [1, 3], x.data).fighters[1].hp, `round ${round}`);
    state = next; state.fighters[1].hp = 1000;
  }
  state.fighters[1].stages.def = 6;
  const fourth = stepBattle(state, [1, 3], x.data);
  assert.ok(fourth.fighters[1].hp > 1000 - 25, String(fourth.fighters[1].hp)); // +6 def: the boost counts again after the window
  assert.ok(expected < 1000);
  const drop = lab({souls: [text, null]}); drop.state.fighters[1].stages.def = -2;
  const dropCtl = lab({}); dropCtl.state.fighters[1].stages.def = -2;
  assert.equal(stepBattle(drop.state, [1, 3], drop.data).fighters[1].hp, stepBattle(dropCtl.state, [1, 3], dropCtl.data).fighters[1].hp);
  const planned = expectedDamage(x.state.fighters[0], x.state.fighters[1], x.data.moves[0], x.data, x.state);
  const noSoul = lab({}); noSoul.state.fighters[1].stages.def = 6;
  assert.ok(planned.strikeDamage > expectedDamage(noSoul.state.fighters[0], noSoul.state.fighters[1], noSoul.data.moves[0], noSoul.data, noSoul.state).strikeDamage * 3);
});

// ---------------------------------------------------------------------------------------------------------------
// Power edits
// ---------------------------------------------------------------------------------------------------------------
test('turn-start power swing applies to both sides for one round, only when the foe has more HP, and not against BOSS', () => {
  const text = '回合开始时,若对方血量高于自身,则本回合内自身技能威力提升30%,对方技能威力下降20%(BOSS无效)';
  const x = lab({souls: [text, null], hp: [500, null]});
  const mine = lab({hp: [500, null], moves: {1: {Power: 52}}}); // 40 * 1.3
  const foes = lab({hp: [500, null], moves: {1: {Power: 32}}}); // 40 * 0.8
  const out = stepBattle(x.state, [1, 1], x.data);
  const ctrl = stepBattle(mine.state, [1, 1], mine.data);
  assert.equal(out.fighters[1].hp, ctrl.fighters[1].hp);
  // Foe damage is reduced: compare against a control whose attacker simply has power 32 (A moves first in both).
  const slowSoul = lab({souls: [null, text], hp: [null, 500], spd: [150, 100]});
  const slowCtrl = lab({hp: [null, 500], moves: {1: {Power: 32}}});
  const slowOut = stepBattle(slowSoul.state, [1, 3], slowSoul.data);
  assert.equal(slowOut.fighters[1].hp, stepBattle(slowCtrl.state, [1, 3], slowCtrl.data).fighters[1].hp + 0);
  assert.ok(foes.state);
  // The holder has more HP: nothing happens. BOSS: nothing happens.
  const ahead = lab({souls: [text, null], hp: [null, 500]});
  const plain = lab({hp: [null, 500]});
  assert.equal(stepBattle(ahead.state, [1, 3], ahead.data).fighters[1].hp, stepBattle(plain.state, [1, 3], plain.data).fighters[1].hp);
  const boss = lab({souls: [text, null], hp: [500, null], boss: 1});
  const bossPlain = lab({hp: [500, null]});
  assert.equal(stepBattle(boss.state, [1, 3], boss.data).fighters[1].hp, stepBattle(bossPlain.state, [1, 3], bossPlain.data).fighters[1].hp);
  // Planner mirror: foe power reduction lowers the expected damage of the attacker.
  const swung = stepBattle(lab({souls: [null, text], hp: [null, 500]}).state, [3, 3], slowSoul.data);
  const attacker = swung.fighters[0], holder = swung.fighters[1];
  const reduced = expectedDamage(attacker, holder, slowSoul.data.moves[0], slowSoul.data, swung);
  const unreduced = expectedDamage(attacker, { ...holder, traits: [] }, slowSoul.data.moves[0], slowSoul.data, swung);
  assert.ok(reduced.dealt <= unreduced.dealt);
});

test('random power add is uniform in range, deterministic per seed and only touches damaging attack skills', () => {
  const x0 = lab({souls: ['攻击技能随机附加15~35点威力', null]});
  const seen = new Set();
  for (let seed = 1; seed <= 200; seed++) {
    const x = lab({souls: ['攻击技能随机附加15~35点威力', null], seed});
    const out = stepBattle(x.state, [1, 3], x.data);
    assert.deepEqual(out, stepBattle(x.state, [1, 3], x.data));
    const extra = Number(texts(out).find(t => t.includes('技能威力 +')).match(/\+(\d+)/)[1]);
    assert.ok(extra >= 15 && extra <= 35, String(extra)); seen.add(extra);
    // Equivalent to a plain attack of that power that has consumed one extra random draw.
    const control = lab({seed, moves: {1: {Power: 40 + extra}}});
    battleRandom(control.state);
    assert.equal(out.fighters[1].hp, stepBattle(control.state, [1, 3], control.data).fighters[1].hp, `seed ${seed}`);
  }
  assert.ok(seen.size >= 15, String(seen.size));
  assert.equal(texts(stepBattle(x0.state, [3, 3], x0.data)).filter(t => t.includes('技能威力')).length, 0);
});

// ---------------------------------------------------------------------------------------------------------------
// Clone, replay, export and strategy
// ---------------------------------------------------------------------------------------------------------------
// Scenarios are driven only by actions and panels (no hand-edited HP), so the exported record replays them.
const SCENARIOS = [
  [REBIRTH_TEXT, {}], [REBIRTH_TEXT + ',重生后2回合内所有技能威力提升50%', {}],
  ['受到致命伤害时有1次机会残留1点体力', {}], ['出战时，若首回合受到致命伤害则保留1点体力', {panel: {hp: 100, atk: 400}}],
  ['若回合内没有受到伤害，则恢复100点体力', {}], ['若本回合没有受到伤害，则下回合受到的伤害减少100点', {}],
  ['先出手时对手本回合无法通过自身技能恢复自身体力', {moves: {3: {SideEffect: [43], SideEffectArg: [2]}}}],
  ['首次出场时带有能抵挡150点伤害的护盾，该护盾持续3回合。', {}],
  ['登场后,第一次攻击必定致命一击;若攻击技能未造成致命一击或未造成伤害则下回合必定致命一击;', {}],
  ['自身每处于一种能力提升状态则附加50点固定伤害,若未触发则每回合吸取对手200点体力', {panel: {hp: 700}, moves: {3: {SideEffect: [4], SideEffectArg: [0, 100, 2]}}}],
  ['若每回合对手先出手，则50%使对手技能失效', {}], ['若对手处于烧伤状态，则对手释放的所有属性技能失效', {}],
  ['在战斗中 攻击和特攻等于其中较高的一项；|登场3回合内无视对手的防御和特防能力提升状态', {spAtk: 300}],
  ['回合开始时,若对方血量高于自身,则本回合内自身技能威力提升30%,对方技能威力下降20%', {}],
  ['攻击技能随机附加15~35点威力', {}],
];

// A log fragment each scenario must produce for at least one holder side, so the scripts really exercise the rule.
const MARKERS = new Map([
  [REBIRTH_TEXT, '重生，体力'], ['受到致命伤害时有1次机会残留1点体力', '魂印令其保留'], ['出战时，若首回合受到致命伤害则保留1点体力', '魂印令其保留'],
  ['若回合内没有受到伤害，则恢复100点体力', '因特性恢复'], ['先出手时对手本回合无法通过自身技能恢复自身体力', '无法通过技能恢复体力'],
  ['首次出场时带有能抵挡150点伤害的护盾，该护盾持续3回合。', '获得 150 点护盾'],
  ['登场后,第一次攻击必定致命一击;若攻击技能未造成致命一击或未造成伤害则下回合必定致命一击;', '打出致命一击'],
  ['自身每处于一种能力提升状态则附加50点固定伤害,若未触发则每回合吸取对手200点体力', '受到特性造成的'],
  ['若每回合对手先出手，则50%使对手技能失效', '因对手魂印失效'], ['攻击技能随机附加15~35点威力', '技能威力 +'],
]);

test('every batch-5 mechanism clones independently, replays from an exported record and matches the structuredClone path', () => {
  for (const [text, options] of SCENARIOS) {
    let fired = !MARKERS.has(text);
    for (const holder of [0, 1]) {
      const souls = holder === 0 ? [text, null] : [null, text];
      const panel = {hp: 200, atk: 150, ...options.panel};
      const stats = [0, 1].map(i => ({...panel, ...(i === holder && options.spAtk ? {spAtk: options.spAtk} : {})}));
      const x = lab({moves: options.moves, souls, stats});
      let state = x.state; const actions = [];
      const script = [[1, 1], [3, 3], [2, 4], [1, 3], [{type: 'item', item: 'hp'}, 1], [1, 1], [3, 1], [4, 2]];
      for (const action of script) {
        if (state.result) break;
        const before = structuredClone(state), next = stepBattle(state, action, x.data);
        actions.push(action);
        assert.deepEqual(state, before, text);
        assert.deepEqual(next, stepBattle(state, action, x.data, structuredClone), `${text} holder ${holder} step ${actions.length}`);
        const copied = cloneBattleState(next);
        assert.deepEqual(copied, structuredClone(next));
        copied.fighters[0].traitState = {...(copied.fighters[0].traitState ?? {}), poke: {k: 'x', a: 0, p: 0, l: 0, b: 0, e: 0}};
        assert.equal(next.fighters[0].traitState?.poke, undefined);
        state = next;
      }
      const saved = JSON.parse(JSON.stringify(makeBattleRecord(x.initial, actions, state, x.data)));
      assert.deepEqual(replayBattleRecord(saved, {...x.data, soulCatalog: null}), state, text);
      assert.ok(saved.battle.limitations.some(l => l.warnings.some(w => w.includes('约定') || w.includes('模型'))), text);
      if (MARKERS.has(text) && texts(state).some(t => t.includes(MARKERS.get(text)))) fired = true;
    }
    assert.ok(fired, `scenario never exercised its rule: ${text}`);
  }
});

test('approximate planning paths accept every new primitive on every hook without throwing or mutating', () => {
  for (const [text, options] of SCENARIOS) {
    const x = lab({moves: options.moves, souls: [text, text]});
    const before = structuredClone(x.state);
    for (const hook of HOOKS) {
      for (const side of [0, 1]) {
        const out = traitApprox(x.state.fighters[side], x.state.fighters[1 - side], hook, x.state, {move: x.data.moves[0], power: 40});
        assert.ok(Number.isFinite(out.outgoingMul) && Number.isFinite(out.foePowerMul), `${text} ${hook}`);
      }
    }
    assert.deepEqual(x.state, before, text);
  }
});

test('soul battles use the exact standard continuation for strategy; a Worker shard reproduces the direct result', async () => {
  const x = lab({souls: [REBIRTH_TEXT, '若每回合对手先出手，则50%使对手技能失效'], hp: [null, 5]});
  const state = x.state; state.round = 8;
  const options = {samples: 1, seed: 7, iterations: 40, approximate: true};
  const before = structuredClone(state);
  const direct = await analyzeStrategy(state, x.data, options), cloned = await analyzeStrategy(state, x.data, {...options, clone: structuredClone});
  assert.deepEqual(direct, cloned); assert.deepEqual(state, before);
  assert.equal(direct.approximate, false);
  assert.ok(direct.souls.every(s => s.mode === 'model' && s.assumptions.length));
  const actions = [legalActions(state, 0), legalActions(state, 1)], chunks = partitionCells(actions[0].length, actions[1].length, 2), workers = [];
  try {
    const parts = await Promise.all(chunks.map((pairs, id) => new Promise((resolve, reject) => {
      const w = new Worker(new URL('./strategy-worker.mjs', import.meta.url)); workers.push(w); w.on('error', reject);
      w.on('message', m => { if (m.ready) w.postMessage({id, state, data: compactData(state, x.data), options, pairs}); else if (m.error) reject(Error(m.error)); else if (m.partial) resolve(m.partial); });
    })));
    assert.deepEqual(assembleStrategy(state, actions, mergeCells(actions, parts), options), direct);
  } finally { await Promise.all(workers.map(w => w.terminate())); }
});

test('search transition: damagedThisRound sees the expected HP loss of the simulated round (潘多拉 #33)', async () => {
  const {expectedStepState} = await import('./strategy-search.mjs');
  const text = '若回合内没有受到伤害，则恢复100点体力';
  // Hit by an attack in the simulated round: no heal, matching the engine.
  const hit = lab({souls: [text, null], hp: [500, null]});
  const real = stepBattle(hit.state, [3, 1], hit.data);
  const predicted = expectedStepState(hit.state, [3, 1], hit.data);
  assert.ok(real.fighters[0].hp < 500, 'the holder takes damage');
  assert.ok(predicted.fighters[0].hp < 500, 'search must not add the no-damage heal on a damaged round');
  // Untouched round (foe uses a status move): the heal applies in both.
  const calm = lab({souls: [text, null], hp: [500, null], moves: {4: {SideEffect: [], SideEffectArg: []}}});
  assert.equal(stepBattle(calm.state, [3, 4], calm.data).fighters[0].hp, 600);
  assert.equal(expectedStepState(calm.state, [3, 4], calm.data).fighters[0].hp, 600);
});
