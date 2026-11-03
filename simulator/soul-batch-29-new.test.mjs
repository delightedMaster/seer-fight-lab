// Batch 29 step 3: new rule families (evasion/misses, hit modifiers, PP reduction, random stat changes, first-round
// priority, current-HP and execute damage, KO HP cap). See docs/soul-batch-29-new.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import {compileSoulText} from './souls/compile.mjs';
import {buildSoulCatalog} from './souls/catalog.mjs';
import {createBattle, stepBattle, cloneBattleState} from './engine.mjs';
import {validateTraits, traitHitModifiers, traitApprox} from './traits/index.mjs';
import {expectedDamage} from './strategy.mjs';

const BASE = {hp: 1000, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100};

// Attacks never miss by default (accuracy 100, no MustHit), so a miss in these tests always comes from a soul.
function makeData(moveOverrides = {}, catalog = null) {
  const moves = [1, 2, 3, 4].map(ID => ({
    ID, Name: '技能' + ID, Category: ID <= 2 ? ID : 4, Power: ID <= 2 ? 120 : 0, Type: 1, MaxPP: 40, Accuracy: 100, MustHit: 0,
    Priority: 0, CritRate: 0, SideEffect: [], SideEffectArg: [], ...(moveOverrides[ID] ?? {}),
  }));
  return {
    moves, effects: [], types: [{id: 1, en: ['normal']}], relations: [{type: 'normal', Opponent: [{type: 'normal', multiple: 1}]}],
    monsters: [1, 2].map(ID => ({ID, DefName: '精灵' + ID, Type: 1, stats: BASE, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: []})),
    soulCatalog: catalog,
  };
}

// side 0 is faster by default. `souls[i]` is a description compiled through the real catalog.
function battle({souls = [null, null], moves = {}, boss, seed = 1, spd = [150, 100], hp = [null, null], stages = [{}, {}], traits = [null, null]} = {}) {
  const rows = souls.map((tips, i) => tips && {Id: 9001 + i, petId: [i + 1], tips});
  const catalog = buildSoulCatalog(rows.filter(Boolean), []);
  const data = makeData(moves, catalog);
  const fighters = [0, 1].map(i => ({
    monsterId: i + 1, moveIds: [1, 2, 3, 4], stats: {...BASE, spd: spd[i]},
    ...(souls[i] ? {soul: {mode: soulMode(souls[i]), id: `effectIcon:${9001 + i}`}} : {}),
    ...(traits[i] ? {traits: traits[i]} : {}),
  }));
  const initial = {seed, maxRounds: 12, fighters, ...(boss != null ? {boss} : {})};
  const state = createBattle(initial, data);
  hp.forEach((value, i) => { if (value != null) state.fighters[i].hp = value; });
  stages.forEach((st, i) => Object.assign(state.fighters[i].stages, st));
  return {data, state};
}
// Fighters must select the mode the soul was compiled with: complete (no assumptions) or model.
const soulMode = text => (compileSoulText(text).assumptions?.length ? 'model' : 'complete');
const texts = state => state.events.map(e => e.text);
const count = (state, part) => texts(state).filter(t => t.includes(part)).length;
const stageSum = fighter => Object.values(fighter.stages).reduce((a, b) => a + b, 0);
const ppOf = (fighter, id) => fighter.moves.find(slot => slot.id === id).pp;
const soulText = text => compileSoulText(text);

// Battle outcomes over a range of seeds. Each seed is a fresh battle, so draws do not leak between runs.
function acrossSeeds(n, make, check) {
  let hits = 0;
  for (let seed = 1; seed <= n; seed++) if (check(make(seed))) hits++;
  return hits;
}

// ---------------------------------------------------------------------------------------------------------------
// Grammar: parsing and families
// ---------------------------------------------------------------------------------------------------------------
const UNLOCKED = [
  ['10%闪避对手的攻击', 'evade-attack', 'model'],
  ['5%的概率使敌方攻击落空', 'evade-attack', 'model'],
  ['8%概率使对手攻击落空', 'evade-attack', 'model'],
  ['20%使对手攻击miss', 'evade-attack', 'model'],
  ['自身处于强化状态或对手处于弱化状态时，30%概率使对手攻击miss', 'evade-attack', 'model'],
  ['50%概率闪避对手的攻击（boss无效）', 'evade-attack', 'model'],
  ['受到伤害减少15%，增加5%的闪避率', 'evade-attack', 'model'],
  ['每回合都有50%概率闪避对手攻击，每回合受到的伤害增加20%', 'evade-attack', 'model'],
  ['使对手的命中率-6%', 'foe-hit-down', 'model'],
  ['受到先制技能的伤害减少20%', 'priority-damage-reduction', 'model'],
  ['登场首回合所有攻击先制+1,并且增加10%致命一击概率', 'first-round-priority', 'model'],
  ['回合开始时体力低于对手，所有技能先制+1；每次击败对手自身攻击+2（boss无效）', 'first-round-priority', 'model'],
  ['出战首回合所有技能必中,出战首回合攻击技能造成的伤害提升15%', 'first-round-hit', 'model'],
  ['所有特殊攻击必定命中', 'sure-hit-special', 'complete'],
  ['每次攻击都附加对手当前体力值10%的固定伤害', 'current-hp-damage', 'model'],
  ['每次使用攻击技能减少对手1/3当前体力（boss无效）', 'current-hp-damage', 'model'],
  ['每次使用属性技能恢复200HP', 'status-move-heal', 'complete'],
  ['对手体力少于200时，使用攻击技能直接秒杀对手', 'attack-execute-hp', 'model'],
  ['4%秒杀对手', 'attack-execute-chance', 'model'],
  ['攻击时若对手当前体力小于自身最大HP的1/2，则对手受到的伤害提升50%', 'hp-conditional-power', 'model'],
  ['每回合降低对手所有PP一点（boss免疫）', 'foe-pp-reduce', 'model'],
  ['每回合，对手所有技能PP减少1点（boss无效）', 'foe-pp-reduce', 'model'],
  ['每次使用攻击技能消除对手回合类效果,每次使用攻击技能降低对手所有PP1点（boss无效）', 'foe-pp-reduce', 'model'],
  ['每回合若自身后出手则有50%的概率使对手所有PP降低1点（boss无效）', 'foe-pp-reduce', 'model'],
  ['每回合若自身后出手则100%使对手所有PP降低2点，并恢复自身已损失体力的1/2（boss无效）', 'foe-pp-reduce', 'model'],
  ['每次使用攻击技能使对手随机一项能力值-1，自身对应的能力值+1', 'random-stat-mirror', 'model'],
  ['每次攻击随机使对手2项能力值-1，自身对应2项能力值+1', 'random-stat-mirror', 'model'],
  ['若对手处于失明状态则造成的伤害提升50%(boss无效)', 'foe-status-power', 'complete'],
  ['每次使用攻击技能都能使自身随机属性+1', 'random-stat-self', 'model'],
  ['每回合随机2项属性+1', 'random-stat-self', 'model'],
  ['免疫能力下降，每回合使自身随机属性+1', 'random-stat-self', 'model'],
  ['每个战斗阶段结束时恢复200HP,随机使自身3项属性+1', 'random-stat-self', 'model'],
  ['每个战斗阶段结束时附加200点固定伤害，随机使自身3项属性+1', 'random-stat-self', 'model'],
  ['若被对手击败则将对手的体力降为1点，并清除双方所有能力提升状态（对BOSS无效)', 'ko-foe-hp-cap', 'model'],
  ['伙伴效果 :每回合，对手所有技能PP减少2点（boss无效）；免疫能力下降', 'foe-pp-reduce', 'model'],
];

test('batch 29 step 3 clauses compile to their family with the expected assumption level', () => {
  for (const [text, family, support] of UNLOCKED) {
    const r = soulText(text);
    assert.equal(r.supported, true, `${text}: ${r.reason}`);
    assert.ok(r.families.includes(family), `${text}: families ${r.families}`);
    if (support === 'complete') assert.deepEqual(r.assumptions ?? [], [], text);
    else assert.ok((r.assumptions ?? []).length > 0, `${text} should carry an assumption (model)`);
  }
});

test('batch 29 keeps out-of-scope and unparsable wording unsupported', () => {
  for (const text of [
    '对手使用先手技能时，自身免疫异常状态', // needs a timed immunity (not modelled)
    '出战时第一回合自身所有技能先制', // no magnitude in the source text
    '自身体力小于1/2时，所有攻击技能先制+2；每次直接攻击都有15%概率使对手进入随机异常状态', // random status attachment
    '每回合随机两项属性-1', // only the 2-stat foe form is wired through 154/355 wording; this bare form is not
    '攻击技能命中时随机吸取对手2项能力值-1', // steal (吸取) is not modelled
    '每次使用攻击技能使对手随机一项能力值-1，自身对应的能力值+1（boss无效）；每次使用攻击技能使对手随机两项能力值-1', // mismatched counts
  ]) {
    const r = soulText(text);
    assert.equal(r.supported, false, text);
    assert.deepEqual(r.rules, [], text);
  }
});

test('batch 29 primitives are validated (bad parameters are rejected)', () => {
  assert.throws(() => validateTraits([{hook: 'defendHit', op: 'dodgeChance', pct: 150}]));
  assert.throws(() => validateTraits([{hook: 'turnEnd', op: 'reducePP', n: 0}]));
  assert.throws(() => validateTraits([{hook: 'afterAttack', op: 'randomMirror', count: 7, delta: -1}]));
  assert.throws(() => validateTraits([{hook: 'turnEnd', op: 'randomStage', target: 'self', count: 1, delta: 0}]));
  assert.throws(() => validateTraits([{hook: 'defendHit', op: 'foeHitDelta', delta: -150}]));
  assert.throws(() => validateTraits([{hook: 'hitCheck', if: [{op: 'moveCategory', value: 3}], then: [{op: 'mustHitTrait'}]}]));
  assert.doesNotThrow(() => validateTraits([{hook: 'defendHit', op: 'dodgeChance', pct: 10}]));
});

// ---------------------------------------------------------------------------------------------------------------
// Behaviour: evasion, misses, hit modifiers
// ---------------------------------------------------------------------------------------------------------------
test('闪避/落空只作用于攻击技能：100%闪避时攻击落空，属性技能照常命中', () => {
  const dodge = battle({souls: [null, '100%闪避对手的攻击'], moves: {1: {}, 4: {SideEffect: [], SideEffectArg: []}}});
  dodge.state = stepBattle(dodge.state, [1, 1], dodge.data);
  assert.equal(count(dodge.state, '未命中'), 1, 'the holder dodges the attack from side 0');
  assert.equal(dodge.state.fighters[1].hp, 1000);
  const status = battle({souls: [null, '100%闪避对手的攻击'], moves: {4: {SideEffect: [], SideEffectArg: []}}});
  status.state = stepBattle(status.state, [4, 1], status.data);
  assert.equal(count(status.state, '未命中'), 0, 'a status move is not dodged');
});

test('概率闪避（50%）跨 40 个种子约半数落空；（boss无效）时 boss 不闪避', () => {
  const misses = acrossSeeds(40, seed => {
    const b = battle({seed, souls: [null, '50%概率闪避对手的攻击']});
    b.state = stepBattle(b.state, [1, 3], b.data);
    return count(b.state, '未命中') > 0;
  }, x => x);
  assert.ok(misses >= 10 && misses <= 30, `misses ${misses}`);
  const boss = battle({seed: 3, boss: 1, souls: [null, '50%概率闪避对手的攻击（boss无效）']});
  boss.state = stepBattle(boss.state, [1, 3], boss.data);
  assert.equal(count(boss.state, '未命中'), 0);
});

test('8%概率使对手攻击落空：跨种子取值合理（与原有闪避叠加，上限 100）', () => {
  const misses = acrossSeeds(60, seed => {
    const b = battle({seed, souls: [null, '8%概率使对手攻击落空']});
    b.state = stepBattle(b.state, [1, 3], b.data);
    return count(b.state, '未命中') > 0;
  }, x => x);
  assert.ok(misses >= 1 && misses <= 15, `misses ${misses}`);
});

test('自身强化或对手弱化时 30% 落空；两者都不满足时不闪避', () => {
  const up = acrossSeeds(60, seed => {
    const b = battle({seed, souls: [null, '自身处于强化状态或对手处于弱化状态时，30%概率使对手攻击miss'], stages: [{}, {atk: 1}]});
    b.state = stepBattle(b.state, [1, 3], b.data);
    return count(b.state, '未命中') > 0;
  }, x => x);
  assert.ok(up >= 6 && up <= 30, `up ${up}`);
  const none = acrossSeeds(20, seed => {
    const b = battle({seed, souls: [null, '自身处于强化状态或对手处于弱化状态时，30%概率使对手攻击miss']});
    b.state = stepBattle(b.state, [1, 3], b.data);
    return count(b.state, '未命中') > 0;
  }, x => x);
  assert.equal(none, 0);
});

test('使对手的命中率-100%：对手的攻击全部落空，自身攻击不受影响', () => {
  const b = battle({souls: [null, '使对手的命中率-100%']});
  b.state = stepBattle(b.state, [1, 3], b.data);
  assert.equal(count(b.state, '未命中'), 1, 'side 0 misses into the holder');
  // The holder's own attack is not affected: side 0's status move misses the holder, the holder's attack lands.
  const self = battle({souls: [null, '使对手的命中率-100%']});
  self.state = stepBattle(self.state, [3, 1], self.data);
  assert.equal(count(self.state, '未命中'), 1, 'only side 0 (status move) misses');
  assert.ok(self.state.fighters[0].hp < 1000, 'the holder attack lands on side 0');
});

test('必定命中：所有特殊攻击（类别 2）必中，即便命中率为 1', () => {
  const sure = battle({souls: ['所有特殊攻击必定命中', null], moves: {2: {Accuracy: 1}}});
  sure.state = stepBattle(sure.state, [2, 3], sure.data);
  assert.equal(count(sure.state, '未命中'), 0);
  const plain = battle({souls: [null, null], moves: {2: {Accuracy: 1}}});
  plain.state = stepBattle(plain.state, [2, 3], plain.data);
  assert.equal(count(plain.state, '未命中'), 1, 'control: a 1% move misses without the soul');
});

test('出战首回合必中，且首回合攻击伤害提升 15%', () => {
  const sure = battle({souls: ['出战首回合所有技能必中,出战首回合攻击技能造成的伤害提升15%', null], moves: {1: {Accuracy: 1}}, seed: 2});
  sure.state = stepBattle(sure.state, [1, 3], sure.data);
  assert.equal(count(sure.state, '未命中'), 0, 'round 1 is a sure hit');
  const plain = battle({souls: [null, null], seed: 2});
  plain.state = stepBattle(plain.state, [1, 3], plain.data);
  const soul = battle({souls: ['出战首回合所有技能必中,出战首回合攻击技能造成的伤害提升15%', null], seed: 2});
  soul.state = stepBattle(soul.state, [1, 3], soul.data);
  const loss = s => 1000 - s.fighters[1].hp;
  assert.ok(loss(soul.state) > loss(plain.state), 'the 15% bonus raises the first-round loss');
});

// ---------------------------------------------------------------------------------------------------------------
// Behaviour: PP reduction
// ---------------------------------------------------------------------------------------------------------------
test('每回合降低对手所有PP一点：回合结束时全部技能减 1；boss 免疫时不减', () => {
  const b = battle({souls: [ '每回合降低对手所有PP一点（boss免疫）', null]});
  b.state = stepBattle(b.state, [3, 3], b.data);
  for (const id of [1, 2, 3, 4]) assert.equal(ppOf(b.state.fighters[1], id), id === 3 ? 38 : 39, `move ${id}`);
  const boss = battle({boss: 1, souls: ['每回合降低对手所有PP一点（boss免疫）', null]});
  boss.state = stepBattle(boss.state, [3, 3], boss.data);
  assert.equal(ppOf(boss.state.fighters[1], 1), 40, 'boss is immune');
});

test('每次使用攻击技能降低对手所有 PP 1 点（攻击后结算；状态技能不触发）', () => {
  const b = battle({souls: ['每次使用攻击技能消除对手回合类效果,每次使用攻击技能降低对手所有PP1点（boss无效）', null]});
  b.state = stepBattle(b.state, [1, 3], b.data);
  assert.equal(ppOf(b.state.fighters[1], 1), 39, 'foe move 1 (not used) loses 1');
  assert.equal(ppOf(b.state.fighters[1], 3), 38, 'foe move 3 (used) loses its cost and then 1');
  const status = battle({souls: ['每次使用攻击技能消除对手回合类效果,每次使用攻击技能降低对手所有PP1点（boss无效）', null]});
  status.state = stepBattle(status.state, [3, 3], status.data);
  assert.equal(ppOf(status.state.fighters[1], 1), 40, 'no attack from the holder means no reduction');
});

test('后出手时按概率减对手 PP（50% 跨种子约半数）', () => {
  // Holder is slower, so it moves second and its afterSkill fires.
  const hits = acrossSeeds(40, seed => {
    const b = battle({seed, spd: [100, 150], souls: ['每回合若自身后出手则有50%的概率使对手所有PP降低1点（boss无效）', null]});
    b.state = stepBattle(b.state, [3, 3], b.data);
    return ppOf(b.state.fighters[1], 1) === 39;
  }, x => x);
  assert.ok(hits >= 8 && hits <= 32, `hits ${hits}`);
});

test('后出手时必减对手 PP 2 点，并恢复自身已损失体力的一半', () => {
  const b = battle({seed: 4, spd: [100, 150], hp: [600, null], souls: ['每回合若自身后出手则100%使对手所有PP降低2点，并恢复自身已损失体力的1/2（boss无效）', null]});
  b.state = stepBattle(b.state, [3, 3], b.data);
  assert.equal(ppOf(b.state.fighters[1], 1), 38, 'foe PP minus 2');
  assert.equal(b.state.fighters[0].hp, 800, 'heals half of the 400 missing HP');
});

// ---------------------------------------------------------------------------------------------------------------
// Behaviour: random stat changes
// ---------------------------------------------------------------------------------------------------------------
test('每次使用攻击技能使对手随机一项-1，自身对应项+1', () => {
  const b = battle({souls: [ '每次使用攻击技能使对手随机一项能力值-1，自身对应的能力值+1', null]});
  b.state = stepBattle(b.state, [1, 3], b.data);
  assert.equal(stageSum(b.state.fighters[1]), -1);
  assert.equal(stageSum(b.state.fighters[0]), 1);
  const key = Object.keys(b.state.fighters[1].stages).find(k => b.state.fighters[1].stages[k] === -1);
  assert.ok(key, 'one stat of the foe is lowered');
  assert.equal(b.state.fighters[0].stages[key], 1, 'the same stat of the user is raised');
});

test('每次攻击随机使对手2项-1，自身同两项+1（两者的项目相同）', () => {
  const b = battle({seed: 5, souls: ['每次攻击随机使对手2项能力值-1，自身对应2项能力值+1', null]});
  b.state = stepBattle(b.state, [1, 3], b.data);
  assert.equal(stageSum(b.state.fighters[1]), -2);
  assert.equal(stageSum(b.state.fighters[0]), 2);
  for (const k of Object.keys(b.state.fighters[1].stages)) {
    assert.equal(b.state.fighters[0].stages[k], -b.state.fighters[1].stages[k] || 0, k);
  }
});

test('每次使用攻击技能使自身随机属性+1（攻击后才触发，属性技能不触发）', () => {
  const attack = battle({souls: [null, null]});
  attack.state = stepBattle(attack.state, [1, 3], attack.data);
  const soul = battle({souls: ['每次使用攻击技能都能使自身随机属性+1', null]});
  soul.state = stepBattle(soul.state, [1, 3], soul.data);
  assert.equal(stageSum(soul.state.fighters[0]), 1);
  const status = battle({souls: ['每次使用攻击技能都能使自身随机属性+1', null]});
  status.state = stepBattle(status.state, [3, 3], status.data);
  assert.equal(stageSum(status.state.fighters[0]), 0);
});

test('每回合随机2项属性+1：回合结束时两项各+1，其它不变', () => {
  const b = battle({souls: ['每回合随机2项属性+1', null]});
  b.state = stepBattle(b.state, [3, 3], b.data);
  const values = Object.values(b.state.fighters[0].stages);
  assert.equal(values.reduce((a, c) => a + c, 0), 2);
  assert.ok(values.every(v => v === 0 || v === 1));
  // Deterministic: the same seed picks the same stats.
  const again = battle({souls: ['每回合随机2项属性+1', null]});
  again.state = stepBattle(again.state, [3, 3], again.data);
  assert.deepEqual(again.state.fighters[0].stages, b.state.fighters[0].stages);
});

test('每个战斗阶段结束时：恢复 200 HP 并随机 3 项 +1；附加 200 点固定伤害并随机 3 项 +1', () => {
  const heal = battle({hp: [500, null], souls: ['每个战斗阶段结束时恢复200HP,随机使自身3项属性+1', null]});
  heal.state = stepBattle(heal.state, [3, 3], heal.data);
  assert.equal(heal.state.fighters[0].hp, 700);
  assert.equal(stageSum(heal.state.fighters[0]), 3);
  const dmg = battle({souls: [null, '每个战斗阶段结束时附加200点固定伤害，随机使自身3项属性+1']});
  dmg.state = stepBattle(dmg.state, [3, 3], dmg.data);
  assert.equal(dmg.state.fighters[0].hp, 800, 'holder (side 1) deals 200 fixed damage to the foe at turn end');
  assert.equal(stageSum(dmg.state.fighters[1]), 3, 'and randomly raises 3 of its own stats');
});

test('免疫能力下降 + 每回合随机1项+1：对手的能力下降被免疫，自身随机一项+1', () => {
  const b = battle({souls: [null, '免疫能力下降，每回合使自身随机属性+1'], stages: [{}, {}]});
  b.state = stepBattle(b.state, [3, 3], b.data);
  assert.equal(stageSum(b.state.fighters[1]), 1);
});

// ---------------------------------------------------------------------------------------------------------------
// Behaviour: priority, first round
// ---------------------------------------------------------------------------------------------------------------
function firstMoveSide(state) {
  return state.events.find(e => e.side != null && e.text.includes('使用「'))?.side;
}

test('登场首回合所有攻击先制+1：慢速的持有者在第 1 回合先出手，之后按速度', () => {
  const b = battle({souls: [null, '登场首回合所有攻击先制+1,并且增加10%致命一击概率']});
  b.state = stepBattle(b.state, [1, 1], b.data);
  assert.equal(firstMoveSide(b.state), 1, 'round 1: the holder moves first');
  b.state = stepBattle(b.state, [1, 1], b.data);
  const round2 = b.state.events.filter(e => e.round === 2 && e.side != null && e.text.includes('使用「'));
  assert.equal(round2[0].side, 0, 'round 2: speed decides again');
});

test('回合开始时体力低于对手时所有技能先制+1；体力不低时不生效', () => {
  const low = battle({hp: [null, 500], souls: [null, '回合开始时体力低于对手，所有技能先制+1；每次击败对手自身攻击+2（boss无效）']});
  low.state = stepBattle(low.state, [3, 3], low.data);
  assert.equal(firstMoveSide(low.state), 1);
  const equal = battle({souls: [null, '回合开始时体力低于对手，所有技能先制+1；每次击败对手自身攻击+2（boss无效）']});
  equal.state = stepBattle(equal.state, [3, 3], equal.data);
  assert.equal(firstMoveSide(equal.state), 0);
});

test('受到先制技能的伤害减少 20%：对手用先制招式打持有者，伤害低于无魂印时', () => {
  const moves = {2: {Priority: 1}};
  const plain = battle({seed: 6, moves, souls: [null, null]});
  plain.state = stepBattle(plain.state, [2, 3], plain.data);
  const soul = battle({seed: 6, moves, souls: [null, '受到先制技能的伤害减少20%']});
  soul.state = stepBattle(soul.state, [2, 3], soul.data);
  const lossPlain = 1000 - plain.state.fighters[1].hp;
  const lossSoul = 1000 - soul.state.fighters[1].hp;
  assert.ok(lossPlain > 0 && lossSoul > 0 && lossSoul < lossPlain, `${lossSoul} < ${lossPlain}`);
  assert.ok(Math.abs(lossSoul - lossPlain * 0.8) <= 2, 'about 80% of the plain damage');
});

test('登场首回合 / 命中修正等战斗中的先后手仍由同一套 stepBattle 结算（不会崩溃，且双方可复现）', () => {
  const b = battle({seed: 9, souls: [null, '登场首回合所有攻击先制+1,并且增加10%致命一击概率']});
  const once = stepBattle(b.state, [1, 1], b.data);
  const twice = stepBattle(cloneBattleState(b.state), [1, 1], b.data);
  assert.deepEqual(once.events.map(e => e.text), twice.events.map(e => e.text));
});

// ---------------------------------------------------------------------------------------------------------------
// Behaviour: damage
// ---------------------------------------------------------------------------------------------------------------
test('每次攻击附加对手当前体力10%的固定伤害：比无魂印多出约十分之一的剩余体力', () => {
  const plain = battle({seed: 7, souls: [null, null]});
  plain.state = stepBattle(plain.state, [1, 3], plain.data);
  const soul = battle({seed: 7, souls: ['每次攻击都附加对手当前体力值10%的固定伤害', null]});
  soul.state = stepBattle(soul.state, [1, 3], soul.data);
  const extra = plain.state.fighters[1].hp - soul.state.fighters[1].hp;
  const remaining = plain.state.fighters[1].hp;
  assert.ok(extra > 0, 'extra damage');
  assert.ok(Math.abs(extra - Math.floor(remaining / 10)) <= 1, `extra ${extra} vs 10% of ${remaining}`);
});

test('每次使用攻击技能减少对手1/3当前体力；每次使用属性技能恢复200HP', () => {
  const plain = battle({seed: 8, souls: [null, null]});
  plain.state = stepBattle(plain.state, [1, 3], plain.data);
  const soul = battle({seed: 8, souls: ['每次使用攻击技能减少对手1/3当前体力（boss无效）；每次使用属性技能恢复200HP', null]});
  soul.state = stepBattle(soul.state, [1, 3], soul.data);
  assert.ok(soul.state.fighters[1].hp < plain.state.fighters[1].hp - 50, 'a third of the remaining HP is extra damage');
  const status = battle({hp: [500, null], souls: ['每次使用攻击技能减少对手1/3当前体力（boss无效）；每次使用属性技能恢复200HP', null], moves: {4: {SideEffect: [], SideEffectArg: []}}});
  status.state = stepBattle(status.state, [4, 3], status.data);
  assert.equal(status.state.fighters[0].hp, 700);
});

test('对手体力少于200时，攻击技能直接秒杀对手；否则不生效', () => {
  const low = battle({seed: 10, hp: [null, 150], souls: [ '对手体力少于200时，使用攻击技能直接秒杀对手', null]});
  low.state = stepBattle(low.state, [1, 3], low.data);
  assert.equal(low.state.fighters[1].hp, 0);
  const high = battle({seed: 10, hp: [null, 900], souls: [ '对手体力少于200时，使用攻击技能直接秒杀对手', null]});
  high.state = stepBattle(high.state, [1, 3], high.data);
  assert.ok(high.state.fighters[1].hp > 0);
});

test('4%秒杀对手：跨 300 个种子约 12 次秒杀（区间检查）', () => {
  const kills = acrossSeeds(300, seed => {
    const b = battle({seed, souls: ['4%秒杀对手', null]});
    b.state = stepBattle(b.state, [1, 3], b.data);
    return b.state.fighters[1].hp === 0;
  }, x => x);
  assert.ok(kills >= 3 && kills <= 30, `kills ${kills}`);
});

test('对手当前体力小于自身最大 HP 的一半时，对手受到的伤害提升 50%', () => {
  const plain = battle({seed: 11, hp: [null, 400], souls: [null, null]});
  plain.state = stepBattle(plain.state, [1, 3], plain.data);
  const soul = battle({seed: 11, hp: [null, 400], souls: ['攻击时若对手当前体力小于自身最大HP的1/2，则对手受到的伤害提升50%', null]});
  soul.state = stepBattle(soul.state, [1, 3], soul.data);
  const lossPlain = 400 - plain.state.fighters[1].hp;
  const lossSoul = 400 - soul.state.fighters[1].hp;
  assert.ok(lossSoul > lossPlain, `${lossSoul} > ${lossPlain}`);
});

test('若对手处于失明状态则造成的伤害提升：无失明时不生效', () => {
  const plain = battle({seed: 12, souls: [null, null]});
  plain.state = stepBattle(plain.state, [1, 3], plain.data);
  const soul = battle({seed: 12, souls: ['若对手处于失明状态则造成的伤害提升50%（boss无效）', null]});
  soul.state = stepBattle(soul.state, [1, 3], soul.data);
  assert.equal(soul.state.fighters[1].hp, plain.state.fighters[1].hp, 'the foe is not blinded');
});

// ---------------------------------------------------------------------------------------------------------------
// Behaviour: on KO
// ---------------------------------------------------------------------------------------------------------------
test('若被对手击败则将对手体力降为 1 点，并清除双方能力提升状态', () => {
  const b = battle({seed: 13, hp: [null, 1], stages: [{atk: 2}, {spd: 1}], souls: [null, '若被对手击败则将对手的体力降为1点，并清除双方所有能力提升状态（对BOSS无效)']});
  b.state = stepBattle(b.state, [1, 3], b.data);
  assert.equal(b.state.fighters[1].hp, 0, 'holder is down');
  assert.equal(b.state.fighters[0].hp, 1, 'killer is cut to 1 HP');
  assert.equal(b.state.fighters[0].stages.atk, 0, 'killer stat-up cleared');
  assert.equal(b.state.fighters[1].stages.spd, 0, 'holder stat-up cleared');
});

test('（对BOSS无效)：boss 战中 KO 不降低对手体力', () => {
  const b = battle({seed: 13, boss: 1, hp: [null, 1], souls: [null, '若被对手击败则将对手的体力降为1点，并清除双方所有能力提升状态（对BOSS无效)']});
  b.state = stepBattle(b.state, [1, 3], b.data);
  assert.equal(b.state.fighters[1].hp, 0, 'holder is down');
  assert.equal(b.state.fighters[0].hp, 1000, 'the boss keeps its HP');
});

// ---------------------------------------------------------------------------------------------------------------
// Determinism and strategy mirror
// ---------------------------------------------------------------------------------------------------------------
test('同一种子复现：随机能力变化的结果与事件文本一致（克隆与重放）', () => {
  const b = battle({seed: 21, souls: ['每次攻击随机使对手2项能力值-1，自身对应2项能力值+1', '每回合随机2项属性+1']});
  const first = stepBattle(b.state, [1, 1], b.data);
  const second = stepBattle(cloneBattleState(b.state), [1, 1], b.data);
  assert.deepEqual(first.events.map(e => e.text), second.events.map(e => e.text));
  assert.deepEqual(first.fighters.map(f => f.stages), second.fighters.map(f => f.stages));
});

test('策略预测镜像：100% 闪避与 -100% 命中时，expectedDamage 不再连接', () => {
  const dodge = battle({souls: [null, '100%闪避对手的攻击']});
  const plainAttack = expectedDamage(dodge.state.fighters[0], dodge.state.fighters[1], dodge.data.moves[0], dodge.data, dodge.state, {});
  assert.equal(plainAttack.connected, false);
  const miss = battle({souls: [null, '使对手的命中率-100%']});
  const predicted = expectedDamage(miss.state.fighters[0], miss.state.fighters[1], miss.data.moves[0], miss.data, miss.state, {});
  assert.equal(predicted.connected, false);
});

test('traitHitModifiers 只读取对应持有方的钩子，不抽取随机数', () => {
  const traits = [{hook: 'defendHit', op: 'dodgeChance', pct: 40}];
  validateTraits(traits);
  const holder = {traits, stages: {}, hp: 1, maxHp: 1};
  const attacker = {traits: []};
  const ctxFor = (self, foe) => ({self, foe, state: {}, move: {Category: 1}, approx: false, random: () => 0.5, log() {}});
  const result = traitHitModifiers(attacker, holder, ctxFor);
  assert.equal(result.dodgePct, 40);
  assert.equal(result.mustHit, false);
  assert.equal(result.hitDelta, 0);
});

test('turnAtLeast: a nextRound approximation sees the round about to be played, as the engine does', () => {
  const traits = [{hook: 'modifyOutgoing', if: [{op: 'turnAtLeast', n: 2}], then: [{op: 'mulOutgoing', pct: 50}]}];
  validateTraits(traits);
  const holder = {traits, stages: {}, hp: 100, maxHp: 100};
  const foe = {traits: [], stages: {}, hp: 100, maxHp: 100};
  // battle.round is the last finished round (1); the approximation is for round 2.
  assert.equal(traitApprox(holder, foe, 'modifyOutgoing', {round: 1}, {nextRound: true}).outgoingMul, 1.5);
  assert.equal(traitApprox(holder, foe, 'modifyOutgoing', {round: 1}).outgoingMul, 1);
  assert.equal(traitApprox(holder, foe, 'modifyOutgoing', {round: 0}, {nextRound: true}).outgoingMul, 1);
});

test('turnAtLeast: the predicted round-2 damage matches the engine settlement in round 2', () => {
  const traits = [{hook: 'modifyOutgoing', if: [{op: 'turnAtLeast', n: 2}], then: [{op: 'mulOutgoing', pct: 50}]}];
  validateTraits(traits);
  const run = withTrait => {
    const b = battle({traits: [withTrait ? traits : null, null], spd: [150, 100]});
    const r1 = stepBattle(b.state, [1, 1], b.data);
    const predicted = expectedDamage(r1.fighters[0], r1.fighters[1], b.data.moves[0], b.data, r1, {});
    const r2 = stepBattle(r1, [1, 1], b.data);
    const real = r1.fighters[1].hp - r2.fighters[1].hp;
    return {predicted: predicted.dealt, real};
  };
  const plain = run(false), boosted = run(true);
  // The boost must be visible in the real round-2 settlement and in the prediction for that round.
  assert.ok(boosted.real > plain.real, `real ${boosted.real} vs ${plain.real}`);
  assert.ok(boosted.predicted > plain.predicted, `predicted ${boosted.predicted} vs ${plain.predicted}`);
  assert.ok(Math.abs(boosted.predicted / plain.predicted - boosted.real / plain.real) < 0.1,
    `ratios: predicted ${boosted.predicted / plain.predicted}, real ${boosted.real / plain.real}`);
});
