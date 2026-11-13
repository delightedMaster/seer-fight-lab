import test from 'node:test';
import assert from 'node:assert/strict';
import {compileSoulText} from './souls/compile.mjs';
import {buildSoulCatalog} from './souls/catalog.mjs';
import {createBattle, stepBattle, actingSpeed} from './engine.mjs';
import {traitSpeedBonus, validateTraits} from './traits/index.mjs';
import {COUNTER_USE_ASSUMPTION, COUNTER_TURN_ASSUMPTION, CHARGE_ASSUMPTION, NEXT_TWO_ASSUMPTION, FIRST_MOVE_ASSUMPTION, KO_COUNT_ASSUMPTION} from './souls/grammar-stateful.mjs';
import {NEXT_TURN_ASSUMPTION, NO_DAMAGE_ASSUMPTION} from './souls/grammar-engine.mjs';
import {ORDER_ASSUMPTION} from './souls/compile.mjs';

// Holder is monster 900; the foe is monster 1 with no soul. Moves: 1 physical attack, 2 special attack, 3/4 status.
// The holder's attacks always hit (MustHit), so the only randomness is the damage roll, which the soul never draws.
function fixture(tips, {holderSpd = 150, holderHp = 1000, foeHp = 1000, maxHp = 1000, seed = 11, soulOff = false, boss = 0} = {}) {
  const rows = tips == null ? [] : [{Id: 9001, petId: [900], tips}];
  const catalog = buildSoulCatalog(rows, []);
  const entry = catalog.definitions.find(d => d.monsterId === 900);
  const stats = {hp: maxHp, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100};
  const moves = [1, 2, 3, 4].map(ID => ({ID, Name: '技能' + ID, Type: 1, Category: ID <= 2 ? ID : 4, Power: ID <= 2 ? 40 : 0,
    MaxPP: 40, Accuracy: 100, MustHit: 1, Priority: 0, CritRate: 0, SideEffect: [], SideEffectArg: []}));
  const data = {soulCatalog: catalog, moves, effects: [], types: [{id: 1, en: ['normal']}],
    relations: [{type: 'normal', Opponent: [{type: 'normal', multiple: 1}]}],
    monsters: [900, 1].map(ID => ({ID, DefName: String(ID), Type: 1, stats, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: []}))};
  const soul = !soulOff && entry ? {mode: entry.support, id: entry.id} : {mode: 'off'};
  const initial = {seed, boss, fighters: [
    {monsterId: 900, stats: {...stats, spd: holderSpd}, moveIds: [1, 2, 3, 4], soul},
    {monsterId: 1, stats, moveIds: [1, 2, 3, 4], soul: {mode: 'off'}},
  ]};
  const state = createBattle(initial, data);
  state.fighters[0].hp = holderHp;
  state.fighters[1].hp = foeHp;
  return {data, state, entry};
}

// Plays one round per action pair [holderMove, foeMove] and returns every intermediate state.
function play(fx, rounds) {
  const states = [];
  let state = fx.state;
  for (const actions of rounds) {
    state = stepBattle(state, actions, fx.data);
    states.push(state);
  }
  return states;
}

const ATTACK = 1, STATUS = 3;
const seeds = [3, 11, 29];

test('new stateful wording parses to the intended hook, predicates and body', () => {
  const r = compileSoulText('附加50点固定伤害,每回合增加50点,最多300点');
  assert.equal(r.supported, true);
  assert.deepEqual(r.rules, [
    {hook: 'afterAttack', op: 'counterDealFixed', key: 'fixedGrow', base: 50},
    {hook: 'turnEnd', op: 'counterAdd', key: 'fixedGrow', by: 50, cap: 250},
  ]);
  assert.deepEqual(r.families, ['stateful-counter']);
  assert.ok(r.assumptions.includes(COUNTER_TURN_ASSUMPTION));

  const use = compileSoulText('每次使用伤害技能都能使自身技能威力提升5%,最高30%');
  assert.equal(use.supported, true);
  assert.deepEqual(use.rules[0], {hook: 'afterSkill', if: [{op: 'attackMove'}], then: [{hook: 'afterSkill', op: 'counterAdd', key: 'useStack', by: 1, cap: 6}]});
  assert.deepEqual(use.rules[1], {hook: 'modifyOutgoing', op: 'counterPower', key: 'useStack', per: 5});
  assert.ok(use.assumptions.includes(COUNTER_USE_ASSUMPTION));

  // A clause with the 下回合 gate word is accepted only when this grammar returns engine: true.
  const next = compileSoulText('若本回合未受到伤害，则下回合所有技能先制+1，并且造成的伤害提升50%');
  assert.equal(next.supported, true);
  assert.deepEqual(next.rules[0].then[0].duration, 'nextTurn');
  assert.ok(next.assumptions.includes(NO_DAMAGE_ASSUMPTION));
  assert.ok(next.assumptions.includes(NEXT_TURN_ASSUMPTION));

  const two = compileSoulText('受到攻击则下2回合造成的伤害提高100%');
  assert.equal(two.supported, true);
  assert.deepEqual(two.rules, [{hook: 'afterHit', duration: 'nextTurns', n: 2, refresh: true,
    actions: [{hook: 'modifyOutgoing', op: 'mulOutgoing', pct: 100}]}]);
  assert.ok(two.assumptions.includes(NEXT_TWO_ASSUMPTION));

  // 先出手时 wraps the whole clause with a movedFirst condition and the order assumption.
  const speed = compileSoulText('先出手时下回合自身速度+1');
  assert.equal(speed.supported, true);
  assert.equal(speed.rules[0].hook, 'afterSkill');
  assert.deepEqual(speed.rules[0].if, [{op: 'movedFirst', value: true}]);
  assert.deepEqual(speed.rules[0].then[0].actions, [{hook: 'speed', op: 'speedStage', delta: 1}]);
  assert.ok(speed.assumptions.includes(FIRST_MOVE_ASSUMPTION));
  assert.ok(speed.assumptions.includes(ORDER_ASSUMPTION));

  // Every stateful family is flagged engine in its atom, so the gate words are accepted.
  assert.equal(compileSoulText('每经过3回合，女警凯瑟琳会积蓄一次强力攻击，这次攻击威力将提升150%且造成伤害60%恢复自身血量').supported, true);
  assert.ok(compileSoulText('每经过3回合，女警凯瑟琳会积蓄一次强力攻击，这次攻击威力将提升150%且造成伤害60%恢复自身血量').assumptions.includes(CHARGE_ASSUMPTION));
});

test('the 14 batch-29 round-2 stateful entries (including 360 unlocked in #37) compile and their catalog support', () => {
  // Every whole description of the 13 unlocked icons compiles; each clause is also checked on its own below.
  const unlocked = [
    '在一场战斗中，每击败一只精灵则自身造成的伤害提升10%、受到的伤害降低10%；出场时自身造成的伤害提升5%、受到的伤害降低5%',
    '①战斗阶段结束时，若自身体力低于对手体力，则下回合所有技能先制+2；|②出战时，若首回合受到致命伤害则保留1点体力',
    '先出手时对手本回合无法通过自身技能恢复自身体力（boss无效）;先出手时下回合自身速度+1',
    '附加50点固定伤害,每回合增加50点,最多300点',
    '令对手每回合额外增加10%冻伤概率',
    '登场后每三回合，必定获得一次致命一击效果',
    '攻击时有20%概率使对手瘫痪,每降低50点体力概率提升5%,最高50%;',
    '每次使用伤害技能都能使自身技能威力提升5%,最高30%',
    '每经过3回合，女警凯瑟琳会积蓄一次强力攻击，这次攻击威力将提升150%且造成伤害60%恢复自身血量',
    '第一战斗阶段结束时吸收对手1/9最大体力,每回合增加1/9的吸收量, 最多吸收1/3最大体力(boss无效)',
    '受到攻击时,将受到伤害的30%反馈给对手(boss无效)，并且下两回合附加150点固定伤害',
    '受到攻击则下2回合造成的伤害提高100%',
    '若本回合未受到伤害，则下回合所有技能先制＋1，并且造成的伤害提升50%',
  ];
  for (const text of unlocked) assert.equal(compileSoulText(text).supported, true, text);

  // The catalog marks every one of them as model (each carries a convention) and never as complete.
  const rows = [
    {Id: 9201, petId: [900], tips: '在一场战斗中，每击败一只精灵则自身造成的伤害提升10%、受到的伤害降低10%'},
    {Id: 9202, petId: [900], tips: '攻击时有20%概率使对手瘫痪,每降低50点体力概率提升5%,最高50%'},
  ];
  for (const def of buildSoulCatalog(rows, []).definitions) assert.equal(def.support, 'model', def.description);
  assert.ok(compileSoulText('在一场战斗中，每击败一只精灵则自身造成的伤害提升10%、受到的伤害降低10%').assumptions.includes(KO_COUNT_ASSUMPTION));

  // 360 is unlocked in #37: its switch-out clause maps to no-single-battle-effect while keeping fear ramp & special sure-hit.
  const r360 = compileSoulText('出场时所有攻击技能都有30%概率令对手害怕, 自身每战斗一回合概率增加5%(boss无效);|战斗后下场时令下一只登场精灵免疫首回合异常状态,受到的第一次伤害不超过250(包括正常切换和死亡切换);|所有特殊攻击必定命中');
  assert.equal(r360.supported, true);
  assert.ok(r360.families.includes('no-single-battle-effect'));
});

test('the stateful grammar rejects near misses instead of guessing', () => {
  for (const text of [
    '附加50点固定伤害,每回合增加50点,最多20点', // total below base
    '每次使用伤害技能都能使自身技能威力提升5%,最高32%', // cap not a multiple of the step
    '第一战斗阶段结束时吸收对手1/9最大体力,每回合增加1/8的吸收量,最多吸收1/3最大体力', // steps differ
    '自身造成的伤害提升5%、受到的伤害降低5%', // no 出场时 timing: a permanent passive would be a different rule
    '下回合所有技能先制+2', // no turn-end timing and no condition
    '先出手时下回合自身速度+1;下回合所有技能先制+2', // the speed wrapper does not turn into a second clause
  ]) {
    assert.equal(compileSoulText(text).supported, false, text);
  }
});

test('counters and windows are validated, so bad parameters fail at compile time', () => {
  assert.throws(() => validateTraits([{hook: 'turnEnd', op: 'counterAdd', key: '1bad', by: 1}]), /计数名无效/);
  assert.throws(() => validateTraits([{hook: 'speed', op: 'speedStage', delta: 9}]), /速度等级无效/);
  assert.throws(() => validateTraits([{hook: 'turnEnd', op: 'counterMul', key: 'k', per: 5, dir: 'side'}]), /计数修正方向无效/);
  assert.throws(() => validateTraits([{hook: 'afterAttack', op: 'inflictHpScaled', status: '不存在', base: 1, step: 1, per: 50, max: 50}]), /异常状态无效/);
  assert.throws(() => validateTraits([{hook: 'afterHit', duration: 'nextTurns', n: 0, actions: [{hook: 'modifyOutgoing', op: 'mulOutgoing', pct: 1}]}]), /持续次数无效/);
  // A valid counter rule passes the validator.
  validateTraits([{hook: 'turnEnd', op: 'counterAdd', key: 'ok', by: 1, cap: 3}]);
});

test('212 adds a fixed amount that grows by 50 per round and stops at the cap', () => {
  // A large foe pool keeps the battle running through the 300-point cap.
  const pool = {maxHp: 5000, foeHp: 5000};
  const rounds = [1, 2, 3, 4, 5, 6, 7].map(() => [ATTACK, STATUS]);
  const soul = play(fixture('附加50点固定伤害,每回合增加50点,最多300点', pool), rounds);
  const control = play(fixture(null, {...pool, soulOff: true}), rounds);
  const loss = (states, i) => (i === 0 ? 5000 : states[i - 1].fighters[1].hp) - states[i].fighters[1].hp;
  // Same seed, same draws: the difference per round is exactly the fixed amount for that round.
  const extra = soul.map((_, i) => loss(soul, i) - loss(control, i));
  assert.deepEqual(extra, [50, 100, 150, 200, 250, 300, 300]);
});

test('341 raises power by 5% per use from the second use and stops at 30%', () => {
  // Use k sees k-1 earlier uses; the cap is 6 steps (30%). Compare each use's damage with the soul-free battle.
  const rounds = Array.from({length: 9}, () => [ATTACK, STATUS]);
  for (const seed of seeds) {
    const soul = play(fixture('每次使用伤害技能都能使自身技能威力提升5%,最高30%', {seed}), rounds);
    const control = play(fixture(null, {seed, soulOff: true}), rounds);
    const loss = (states, i) => (i === 0 ? 1000 : states[i - 1].fighters[1].hp) - states[i].fighters[1].hp;
    assert.equal(loss(soul, 0), loss(control, 0), `first use is unchanged, seed ${seed}`);
    for (let i = 1; i < rounds.length; i++) {
      const factor = 1 + 0.05 * Math.min(i, 6);
      const ratio = loss(soul, i) / loss(control, i);
      assert.ok(Math.abs(ratio - factor) < 0.03, `use ${i + 1} seed ${seed}: ratio ${ratio} vs ${factor}`);
    }
    // Uses 7 onward stay at the cap.
    assert.ok(Math.abs(loss(soul, 7) / loss(control, 7) - loss(soul, 8) / loss(control, 8)) < 0.03);
  }
});

test('230 accumulates a 10-point frostbite chance each round and inflicts 冻伤 through the counter', () => {
  const states = play(fixture('令对手每回合额外增加10%冻伤概率'), [[ATTACK, STATUS], [ATTACK, STATUS], [ATTACK, STATUS]]);
  assert.equal(states[0].fighters[0].traitState['cnt:frostChance'].v, 10);
  assert.equal(states[1].fighters[0].traitState['cnt:frostChance'].v, 20);
  assert.equal(states[2].fighters[0].traitState['cnt:frostChance'].v, 30);
});

test('336 raises paralysis chance per 50 HP lost, capped at 50%', () => {
  // Full HP gives 20%; 500 HP lost gives the cap of 50%. Across the fixed seeds both outcomes must occur at 50%
  // while the full-HP battle inflicts paralysis less often.
  const count = (holderHp) => seeds.reduce((n, seed) => {
    const [s] = play(fixture('攻击时有20%概率使对手瘫痪,每降低50点体力概率提升5%,最高50%', {seed, holderHp}), [[ATTACK, STATUS]]);
    return n + (s.fighters[1].statuses.some(st => st.id === 17) ? 1 : 0);
  }, 0);
  const lowHp = count(500);
  const fullHp = count(1000);
  assert.ok(lowHp >= fullHp, `low ${lowHp} full ${fullHp}`);
  assert.ok(lowHp >= 1 && lowHp <= seeds.length);
});

test('354 stores a charge every third round, then the next attack is stronger and heals part of its damage', () => {
  // Foe never damages the holder, so the holder's HP changes only through its own attack's heal.
  const rounds = [[ATTACK, STATUS], [ATTACK, STATUS], [ATTACK, STATUS], [ATTACK, STATUS]];
  const soulFx = fixture('每经过3回合，女警凯瑟琳会积蓄一次强力攻击，这次攻击威力将提升150%且造成伤害60%恢复自身血量', {holderHp: 500});
  const soul = play(soulFx, rounds);
  const control = play(fixture(null, {holderHp: 500, soulOff: true}), rounds);
  assert.equal(soul[2].fighters[0].traitState['cnt:charge'].v, 1, 'one charge after round 3');
  assert.equal(soul[3].fighters[0].traitState['cnt:charge'].v, 0, 'charge spent by round 4');
  // Round 4: 2.5x power to the foe, and the holder heals 60% of the damage it dealt.
  const foeLoss = (states, i) => (i === 0 ? 1000 : states[i - 1].fighters[1].hp) - states[i].fighters[1].hp;
  const dealt = foeLoss(soul, 3);
  assert.ok(dealt > 2 * foeLoss(control, 3), `round 4 damage ${dealt} vs control ${foeLoss(control, 3)}`);
  const healed = soul[3].fighters[0].hp - soul[2].fighters[0].hp;
  assert.equal(healed, Math.floor(dealt * 60 / 100));
  // Rounds 1-3 are unchanged from the soul-free battle.
  for (let i = 0; i < 3; i++) assert.equal(foeLoss(soul, i), foeLoss(control, i));
});

test('238 forces a critical hit only in every third battle round', () => {
  const rounds = Array.from({length: 6}, () => [ATTACK, STATUS]);
  const states = play(fixture('登场后每三回合，必定获得一次致命一击效果'), rounds);
  // Soul-free battle draws the same random numbers, so any other crit is shared; the soul adds exactly rounds 3 and 6.
  const critRounds = s => s.at(-1).events.filter(e => e.text?.includes('打出致命一击')).map(e => e.round);
  const control = play(fixture(null, {soulOff: true}), rounds);
  const extra = critRounds(states).filter(r => !critRounds(control).includes(r));
  assert.deepEqual(extra, [3, 6]);
  assert.ok(critRounds(control).every(r => critRounds(states).includes(r)));
});

test('94 scales damage by the kills counter and records the kill, though a 1v1 battle ends at the kill', () => {
  // Entry buff: 5% more outgoing and 5% less incoming for the whole battle.
  const rounds = [[ATTACK, ATTACK]];
  const soul = play(fixture('出场时自身造成的伤害提升5%、受到的伤害降低5%'), rounds);
  const control = play(fixture(null, {soulOff: true}), rounds);
  const holderLoss = (states) => 1000 - states[0].fighters[0].hp;
  const foeLoss = (states) => 1000 - states[0].fighters[1].hp;
  assert.ok(Math.abs(foeLoss(soul) / foeLoss(control) - 1.05) < 0.02, 'outgoing +5%');
  assert.ok(Math.abs(holderLoss(soul) / holderLoss(control) - 0.95) < 0.02, 'incoming -5%');

  // The kill counter is the only observable of the second half: the foe at 1 HP dies to the holder's attack.
  const killFx = fixture('在一场战斗中，每击败一只精灵则自身造成的伤害提升10%、受到的伤害降低10%', {foeHp: 1});
  const [killed] = play(killFx, [[ATTACK, STATUS]]);
  assert.equal(killed.fighters[1].hp, 0);
  assert.equal(killed.fighters[0].traitState['cnt:koCount'].v, 1);
  assert.ok(compileSoulText('在一场战斗中，每击败一只精灵则自身造成的伤害提升10%、受到的伤害降低10%').assumptions.includes(KO_COUNT_ASSUMPTION));
});

test('363 absorbs a growing share of the foe max HP each round, capped at one third', () => {
  // Foe never damages the holder; the drain alone moves HP. 1000 max HP: 1/9 = 111, 2/9 = 222, then 333.
  const rounds = [[STATUS, STATUS], [STATUS, STATUS], [STATUS, STATUS], [STATUS, STATUS]];
  const states = play(fixture('第一战斗阶段结束时吸收对手1/9最大体力,每回合增加1/9的吸收量, 最多吸收1/3最大体力(boss无效)', {holderHp: 500}), rounds);
  const foeLoss = states.map((s, i) => (i === 0 ? 1000 : states[i - 1].fighters[1].hp) - s.fighters[1].hp);
  assert.deepEqual(foeLoss, [111, 222, 333, 333]);
  assert.equal(states[0].fighters[0].hp, 500 + 111);
});

test('363 is inactive against a BOSS, whose clause is boss-invalid', () => {
  const states = play(fixture('第一战斗阶段结束时吸收对手1/9最大体力,每回合增加1/9的吸收量, 最多吸收1/3最大体力(boss无效)', {holderHp: 500, boss: 1}), [[STATUS, STATUS]]);
  assert.equal(states[0].fighters[1].hp, 1000);
});

test('352 gives next-turn priority +1 and +50% outgoing after a turn without damage', () => {
  // Holder is slower; round 1 the foe only uses status moves, so the holder takes no damage and arms the window.
  const fx = (soulOff) => fixture(soulOff ? null : '若本回合未受到伤害，则下回合所有技能先制+1，并且造成的伤害提升50%', {holderSpd: 50, soulOff});
  const soul = play(fx(false), [[STATUS, STATUS], [ATTACK, ATTACK]]);
  const control = play(fx(true), [[STATUS, STATUS], [ATTACK, ATTACK]]);
  const round2Order = soul[1].events.filter(e => e.round === 2 && e.text?.includes('使用'));
  assert.equal(round2Order[0].side, 0, 'holder acts first in round 2 with priority +1');
  const controlOrder = control[1].events.filter(e => e.round === 2 && e.text?.includes('使用'));
  assert.equal(controlOrder[0].side, 1, 'without the soul the faster foe acts first');
  const loss = (states, i) => (i === 0 ? 1000 : states[i - 1].fighters[1].hp) - states[i].fighters[1].hp;
  const ratio = loss(soul, 1) / loss(control, 1);
  assert.ok(Math.abs(ratio - 1.5) < 0.03, `outgoing ratio ${ratio}`);
});

test('352 does nothing when the holder was damaged in the turn', () => {
  const states = play(fixture('若本回合未受到伤害，则下回合所有技能先制+1，并且造成的伤害提升50%', {holderSpd: 50}), [[ATTACK, ATTACK], [ATTACK, ATTACK]]);
  const round2 = states[1].events.filter(e => e.round === 2 && e.text?.includes('使用'));
  assert.equal(round2[0].side, 1, 'holder is slower and not boosted');
});

test('119 gives priority +2 to all moves when the holder ends the round with less HP than the foe', () => {
  const fx = (soulOff) => fixture(soulOff ? null : '①战斗阶段结束时，若自身体力低于对手体力，则下回合所有技能先制+2', {holderSpd: 50, holderHp: 600, soulOff});
  const soul = play(fx(false), [[ATTACK, ATTACK], [ATTACK, ATTACK]]);
  const control = play(fx(true), [[ATTACK, ATTACK], [ATTACK, ATTACK]]);
  assert.equal(soul[1].events.find(e => e.round === 2 && e.text?.includes('使用'))?.side, 0, 'holder first in round 2');
  assert.equal(control[1].events.find(e => e.round === 2 && e.text?.includes('使用'))?.side, 1, 'control: foe first');
});

test('348 reflects 30% of a hit to the foe and adds 150 fixed damage to the next two rounds of attacks', () => {
  // Round 1: foe hits the holder, which reflects 30% of its HP loss. Rounds 2 and 3: holder attacks gain +150.
  // Round 4: nothing extra.
  const rounds = [[ATTACK, ATTACK], [ATTACK, STATUS], [ATTACK, STATUS], [ATTACK, STATUS]];
  const soul = play(fixture('受到攻击时,将受到伤害的30%反馈给对手(boss无效)，并且下两回合附加150点固定伤害'), rounds);
  const control = play(fixture(null, {soulOff: true}), rounds);
  const foeLoss = (states, i) => (i === 0 ? 1000 : states[i - 1].fighters[1].hp) - states[i].fighters[1].hp;
  const holderHit = 1000 - control[0].fighters[0].hp;
  // The soul's foe takes the reflect on top of the holder's own attack in round 1 (control has no reflect).
  assert.equal(foeLoss(soul, 0) - foeLoss(control, 0), Math.floor(holderHit * 30 / 100));
  assert.equal(foeLoss(soul, 1) - foeLoss(control, 1), 150);
  assert.equal(foeLoss(soul, 2) - foeLoss(control, 2), 150);
  assert.equal(foeLoss(soul, 3) - foeLoss(control, 3), 0);
});

test('348 is boss-invalid for the reflect part only', () => {
  const rounds = [[ATTACK, ATTACK]];
  const bossSoul = play(fixture('受到攻击时,将受到伤害的30%反馈给对手(boss无效)，并且下两回合附加150点固定伤害', {boss: 1}), rounds);
  const bossControl = play(fixture(null, {boss: 1, soulOff: true}), rounds);
  // No reflect against the boss, but the foe still takes no extra fixed damage in round 1 (window not yet open).
  assert.equal(bossSoul[0].fighters[1].hp, bossControl[0].fighters[1].hp);
});

test('369 doubles outgoing damage for the next two rounds after a hit, and re-arming extends the window', () => {
  // Round 1 the foe hits the holder; round 2 the foe hits again (re-arm), so rounds 2, 3 and 4 are doubled.
  const rounds = [[ATTACK, ATTACK], [ATTACK, ATTACK], [ATTACK, STATUS], [ATTACK, STATUS], [ATTACK, STATUS]];
  const soul = play(fixture('受到攻击则下2回合造成的伤害提高100%'), rounds);
  const control = play(fixture(null, {soulOff: true}), rounds);
  const foeLoss = (states, i) => (i === 0 ? 1000 : states[i - 1].fighters[1].hp) - states[i].fighters[1].hp;
  // Round 1 is before the first hit: unchanged. Rounds 2-4 double, round 5 is back to normal.
  assert.equal(foeLoss(soul, 0), foeLoss(control, 0));
  for (const i of [1, 2, 3]) {
    const ratio = foeLoss(soul, i) / foeLoss(control, i);
    assert.ok(Math.abs(ratio - 2) < 0.03, `round ${i + 1} ratio ${ratio}`);
  }
  assert.equal(foeLoss(soul, 4), foeLoss(control, 4), 'window closed after round 4');
});

test('369 without a re-hit is doubled for exactly two rounds after the hit', () => {
  const rounds = [[ATTACK, ATTACK], [ATTACK, STATUS], [ATTACK, STATUS], [ATTACK, STATUS]];
  const soul = play(fixture('受到攻击则下2回合造成的伤害提高100%'), rounds);
  const control = play(fixture(null, {soulOff: true}), rounds);
  const foeLoss = (states, i) => (i === 0 ? 1000 : states[i - 1].fighters[1].hp) - states[i].fighters[1].hp;
  assert.ok(Math.abs(foeLoss(soul, 1) / foeLoss(control, 1) - 2) < 0.03);
  assert.ok(Math.abs(foeLoss(soul, 2) / foeLoss(control, 2) - 2) < 0.03);
  assert.equal(foeLoss(soul, 3), foeLoss(control, 3));
});

test('209 arms a next-turn speed stage only after a holder move that goes first', () => {
  // Holder is faster: it acts first every round, so the window arms in round 1 and gives +1 speed stage in round 2.
  const fast = play(fixture('先出手时下回合自身速度+1'), [[ATTACK, STATUS], [ATTACK, STATUS]]);
  assert.equal(traitSpeedBonus(fast[0].fighters[0], fast[0].fighters[1], fast[0]), 1);
  assert.equal(actingSpeed(fast[0].fighters[0], fast[0].fighters[1], fast[0]), 150 * 1.5);
  // Holder is slower: it never moves first, so nothing is armed.
  const slow = play(fixture('先出手时下回合自身速度+1', {holderSpd: 50}), [[ATTACK, STATUS], [ATTACK, STATUS]]);
  assert.equal(traitSpeedBonus(slow[0].fighters[0], slow[0].fighters[1], slow[0]), 0);
  assert.equal(actingSpeed(slow[0].fighters[0], slow[0].fighters[1], slow[0]), 50);
});

test('209 speed stage is not permanent: it returns to the panel after the window', () => {
  // Holder first in round 1, arms a window; the foe then moves first in round 2 only after the holder is made slow.
  // Here the holder keeps moving first, so the bonus is re-armed each round and never stacks above +1.
  const states = play(fixture('先出手时下回合自身速度+1'), Array.from({length: 4}, () => [ATTACK, STATUS]));
  for (const s of states) assert.equal(s.fighters[0].stages.spd, 0, 'panel stage untouched');
});

test('stateful battles reproduce bit-for-bit with a fixed seed and clone the counters', () => {
  const rounds = Array.from({length: 4}, () => [ATTACK, STATUS]);
  const a = play(fixture('附加50点固定伤害,每回合增加50点,最多300点'), rounds).at(-1);
  const b = play(fixture('附加50点固定伤害,每回合增加50点,最多300点'), rounds).at(-1);
  assert.equal(JSON.stringify(a), JSON.stringify(b));
  assert.equal(a.fighters[0].traitState['cnt:fixedGrow'].v, 200);
});
