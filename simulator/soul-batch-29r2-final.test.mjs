import test from 'node:test';
import assert from 'node:assert/strict';
import {compileSoulText} from './souls/compile.mjs';
import {buildSoulCatalog} from './souls/catalog.mjs';
import {createBattle, stepBattle} from './engine.mjs';
import {STATUS_DEFS} from './statuses.mjs';
import {FULL_HP_TURN_ASSUMPTION, FOE_ABNORMAL_END_ASSUMPTION, FIRST_TURN_PRIORITY_ASSUMPTION, PERMANENT_ATTACK_ASSUMPTION, SELF_PP_REFUND_ASSUMPTION, BURN_WINDOW_ASSUMPTION} from './souls/grammar-final.mjs';

const BURN = Object.values(STATUS_DEFS).find(def => def.name === '烧伤').id;
const POISON = Object.values(STATUS_DEFS).find(def => def.name === '中毒').id;

// Same fixture style as soul-batch-29r2-stateful.test.mjs: holder is monster 900 (with the soul), foe is monster 1.
// Moves: 1 physical attack (power 40), 2 special attack, 3/4 status moves. Every move hits.
function fixture(tips, {holderSpd = 150, holderHp = 1000, foeHp = 1000, maxHp = 1000, seed = 11, soulOff = false} = {}) {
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
  const initial = {seed, boss: 0, fighters: [
    {monsterId: 900, stats: {...stats, spd: holderSpd}, moveIds: [1, 2, 3, 4], soul},
    {monsterId: 1, stats, moveIds: [1, 2, 3, 4], soul: {mode: 'off'}},
  ]};
  const state = createBattle(initial, data);
  state.fighters[0].hp = holderHp;
  state.fighters[1].hp = foeHp;
  return {data, state, entry};
}

const holderOf = state => state.fighters[0];
const foeOf = state => state.fighters[1];

test('parse: each closing form compiles to a model clause with its assumption', () => {
  const cases = [
    ['满体力时对手防御-1', FULL_HP_TURN_ASSUMPTION],
    ['对手处于异常状态时则自身速度+1', FOE_ABNORMAL_END_ASSUMPTION],
    ['出战时第一回合自身所有技能先制', FIRST_TURN_PRIORITY_ASSUMPTION],
    ['阿萨斯激活特效攻击力增加8%', PERMANENT_ATTACK_ASSUMPTION],
    ['自身处于能力提升时使用技能不消耗PP', SELF_PP_REFUND_ASSUMPTION],
    ['当回合若自身处于烧伤状态，则自身造成的伤害提升50%', BURN_WINDOW_ASSUMPTION],
    ['当回合若对手处于烧伤状态，则当回合结束后自身恢复1/3最大HP', BURN_WINDOW_ASSUMPTION],
  ];
  for (const [text, assumption] of cases) {
    const r = compileSoulText(text);
    assert.equal(r.supported, true, text);
    assert.ok(r.rules.length > 0, text);
    assert.ok(r.assumptions.includes(assumption), text);
  }
});

test('parse: forms outside the closing scope stay unsupported', () => {
  for (const text of [
    '满体力时对手防御-1且速度+1', // extra clause
    '自身处于能力提升时使用技能消耗2PP', // not the PP refund
    '当回合若自身处于冻伤状态，则自身造成的伤害提升50%', // other status
  ]) {
    assert.equal(compileSoulText(text).supported, false, text);
  }
});

test('battle: 满体力 holder lowers the foe defence at each turn start only while at full HP', () => {
  const fx = fixture('满体力时对手防御-1');
  let state = stepBattle(fx.state, [1, 1], fx.data);
  assert.equal(foeOf(state).stages.def, -1);
  // The holder is below full HP: no further drop next round.
  const fx2 = fixture('满体力时对手防御-1', {holderHp: 600});
  state = stepBattle(fx2.state, [1, 1], fx2.data);
  assert.equal(foeOf(state).stages.def, 0);
});

test('battle: 对手处于异常状态 raises the holder speed stage at round end', () => {
  const fx = fixture('对手处于异常状态时则自身速度+1');
  fx.state.fighters[1].statuses = [{id: POISON, turns: 5}];
  const state = stepBattle(fx.state, [3, 3], fx.data);
  assert.equal(holderOf(state).stages.spd, 1);
  // Without a status on the foe nothing changes.
  const plain = fixture('对手处于异常状态时则自身速度+1');
  assert.equal(holderOf(stepBattle(plain.state, [3, 3], plain.data)).stages.spd, 0);
});

test('battle: 第一回合 all-skill priority applies only in the first battle round', () => {
  // Holder is slower. Holder uses status move 3, foe uses status move 4 (both priority 0).
  const fx = fixture('出战时第一回合自身所有技能先制', {holderSpd: 50});
  fx.state.fighters[1].stats.spd = 150;
  const first = stepBattle(fx.state, [3, 4], fx.data);
  const usedIn = (state, round) => state.events.filter(e => e.round === round && /使用「/.test(e.text)).map(e => e.text);
  assert.match(usedIn(first, 1)[0], /技能3/, 'holder acts first in round 1');
  const second = stepBattle(first, [3, 4], fx.data);
  assert.match(usedIn(second, 2)[0], /技能4/, 'faster foe acts first in round 2');
});

test('battle: 阿萨斯 permanent attack increase raises outgoing damage over the same soulless attack', () => {
  const withSoul = fixture('阿萨斯激活特效攻击力增加8%');
  const without = fixture(null);
  const a = stepBattle(withSoul.state, [1, 1], withSoul.data);
  const b = stepBattle(without.state, [1, 1], without.data);
  const dmgSoul = 1000 - foeOf(a).hp;
  const dmgBase = 1000 - foeOf(b).hp;
  assert.ok(dmgBase > 0);
  assert.ok(dmgSoul > dmgBase, `soul ${dmgSoul} vs base ${dmgBase}`);
});

test('battle: 能力提升 holder keeps the PP of a skill it uses; without the stage it pays PP', () => {
  const fx = fixture('自身处于能力提升时使用技能不消耗PP');
  fx.state.fighters[0].stages.atk = 1;
  const after = stepBattle(fx.state, [1, 3], fx.data);
  assert.equal(holderOf(after).moves[0].pp, 40, 'PP kept while raised');
  const plain = fixture('自身处于能力提升时使用技能不消耗PP');
  const after2 = stepBattle(plain.state, [1, 3], plain.data);
  assert.equal(holderOf(after2).moves[0].pp, 39, 'PP paid without the raise');
});

test('battle: burn windows: foe burned -> holder heals 1/3 max HP at round end; holder burned -> +50% damage', () => {
  const heal = fixture('当回合若对手处于烧伤状态，则当回合结束后自身恢复1/3最大HP', {holderHp: 500});
  heal.state.fighters[1].statuses = [{id: BURN, turns: 5}];
  const healed = stepBattle(heal.state, [3, 3], heal.data);
  assert.ok(holderOf(healed).hp >= 500 + 333, `holder hp ${holderOf(healed).hp}`);
  // Both sides burned in the same way; only the soul differs, so the comparison isolates the +50%.
  const boost = fixture('当回合若自身处于烧伤状态，则自身造成的伤害提升50%');
  boost.state.fighters[0].statuses = [{id: BURN, turns: 5}];
  const burned = stepBattle(boost.state, [1, 3], boost.data);
  const plainFx = fixture('当回合若自身处于烧伤状态，则自身造成的伤害提升50%', {soulOff: true});
  plainFx.state.fighters[0].statuses = [{id: BURN, turns: 5}];
  const plain = stepBattle(plainFx.state, [1, 3], plainFx.data);
  assert.ok(1000 - foeOf(burned).hp > 1000 - foeOf(plain).hp, `soul ${1000 - foeOf(burned).hp} vs off ${1000 - foeOf(plain).hp}`);
});
