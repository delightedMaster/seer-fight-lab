import test from 'node:test';
import assert from 'node:assert/strict';
import {loadData, defaultDataRoot} from '../../data.mjs';
import {createBattle, stepBattle} from '../../engine.mjs';
import {PRIMITIVES} from '../../traits/index.mjs';
import {hasTao} from '../../effects/meta-batch3b.mjs';
import {heroGloryLayers} from '../../effects/meta-batch3a.mjs';
import {xinghuangHasBlessing, xinghuangHasProtection} from '../../traits/meta-ops-b12a.mjs';
import {hasBafangZhenwudi, onFoeSkillCompleteB4B} from '../../traits/meta-ops-b4b.mjs';
import {ensureShenhunState} from '../../traits/meta-ops-b5.mjs';
import {hasStatusImmunity} from '../../statuses.mjs';

const data = loadData({dataRoot: defaultDataRoot()});
const wait = {type: 'item', item: 'pp'};

const cfg = (monsterId, soulId, moveIds, extra = {}) => ({
  monsterId,
  moveIds,
  soul: soulId ? {mode: 'model', id: soulId} : {mode: 'off'},
  ...extra,
});

const plain = (extra = {}) => cfg(1, null, [10001, 10002, 10003, 20001], {
  stats: {hp: 1000, atk: 300, def: 200, spAtk: 300, spDef: 200, spd: 250},
  ...extra,
});

const dihuang = (extra = {}) => cfg(4950, 'effectIcon:2149', [38566, 29466, 29467, 38567, 38568], {
  stats: {hp: 1000, atk: 450, def: 300, spAtk: 200, spDef: 300, spd: 350},
  ...extra,
});

const xinghuang = (extra = {}) => cfg(3291, 'effectIcon:622', [25294, 30379, 25295, 30380, 30381], {
  stats: {hp: 1200, atk: 450, def: 350, spAtk: 300, spDef: 350, spd: 350},
  ...extra,
});

const wuji = (extra = {}) => cfg(4800, 'effectIcon:2009', [29149, 38104, 29150, 38087, 38088], {
  stats: {hp: 1000, atk: 500, def: 300, spAtk: 200, spDef: 300, spd: 300},
  ...extra,
});

const shenhunSp = (extra = {}) => cfg(13311, 'effectIcon:2162', [38624, 29502, 29503, 38625, 38626], {
  stats: {hp: 1200, atk: 450, def: 350, spAtk: 300, spDef: 350, spd: 350},
  ...extra,
});

const xuanwu = (extra = {}) => cfg(4995, 'effectIcon:2144', [38548, 29463, 29464, 38549, 38550], {
  stats: {hp: 1200, atk: 450, def: 400, spAtk: 300, spDef: 400, spd: 300},
  ...extra,
});

const weiershi = (extra = {}) => cfg(4000, 'effectIcon:2098', [29371, 38421, 32106, 38422, 38423], {
  stats: {hp: 1200, atk: 300, def: 350, spAtk: 450, spDef: 350, spd: 300},
  ...extra,
});

const leiyi = (extra = {}) => cfg(4946, 'effectIcon:2146', [38536, 29455, 29456, 38537, 38538], {
  stats: {hp: 1200, atk: 450, def: 350, spAtk: 300, spDef: 350, spd: 350},
  ...extra,
});

const qiao = (extra = {}) => cfg(4186, 'effectIcon:2028', [38148, 38147, 29188, 29187, 37295], {
  stats: {hp: 1200, atk: 300, def: 350, spAtk: 450, spDef: 350, spd: 300},
  ...extra,
});

test('Fix #1: 4950 帝皇之戎 + 3291 瀚宇星皇同队时，星皇之赐/佑仅指定 4950 且不三倍回血', () => {
  // 首发为普通队友，场下同时有 4950 与 3291 -> 首发不应白嫖星皇之赐/星皇之佑
  const b1 = createBattle({
    seed: 101,
    mode: 'experimental',
    teams: [[plain(), dihuang(), xinghuang()], [plain()]],
  }, data);
  assert.equal(xinghuangHasBlessing(b1.fighters[0], b1), false, '非 4950 队友不应获得星皇之赐');
  assert.equal(xinghuangHasProtection(b1.fighters[0], b1), false, '非 4950 首发不应获得星皇之佑');
  b1.fighters[0].hp = 500;
  const b1After = stepBattle(b1, [20001, wait], data);
  assert.equal(b1After.fighters[0].hp, 500, '非 4950 队友行动后不应触发星皇之赐回血');

  // 首发为 4950，场下有 3291 -> 4950 行动后回血严格为 floor(maxHp/8) * 2（而非 3 倍）
  const b2 = createBattle({
    seed: 102,
    mode: 'experimental',
    teams: [[dihuang(), xinghuang()], [plain()]],
  }, data);
  const maxHp = b2.fighters[0].maxHp;
  b2.fighters[0].hp = 400;
  const b2After = stepBattle(b2, [29466, wait], data);
  const expectedHeal = Math.floor(maxHp / 8) * 2;
  assert.equal(b2After.fighters[0].hp - 400, expectedHeal, `4950 应精确恢复 2/8 maxHp (${expectedHeal})，而非 3 倍`);
});

test('Fix #2: 4950 帝皇之戎「讨」首击 0 伤不误触 50% 粉伤 + 副位钺累计 >=600 伤触发多次控场', () => {
  const b = createBattle({seed: 103, mode: 'experimental', fighters: [dihuang(), plain()]}, data);
  const self = b.fighters[0];
  const foe = b.fighters[1];
  const dmgLogs = [];
  const makeCtx = (dealt) => ({
    approx: false, state: b, self, foe, side: 0, hit: true, dealt,
    log: m => dmgLogs.push(m),
    damage: (t, n) => { const d = Math.min(t.hp, Math.floor(n)); t.hp -= d; return d; },
    applyPink: (_t, n) => Math.floor(n),
    heal: (t, n) => { const g = Math.min(t.maxHp - t.hp, Math.floor(n)); t.hp += g; return g; },
  });

  // 第 1 次 0 伤命中尚未持有「讨」的对手：只挂「讨」，不扣 50% 血
  assert.equal(hasTao(foe), false);
  PRIMITIVES.dihuangAfterAttack({}, makeCtx(0));
  assert.equal(hasTao(foe), true, '首击后应挂上「讨」');
  assert.equal(foe.hp, foe.maxHp, '首击尚未持有「讨」时不应立刻扣 50% 粉伤');

  // 第 2 次 0 伤命中已持有「讨」的对手：触发 50% 百分比伤害
  PRIMITIVES.dihuangAfterAttack({}, makeCtx(0));
  assert.equal(foe.hp, foe.maxHp - Math.floor(foe.maxHp * 0.5), '已有「讨」时 0 伤应扣 50% 最大体力');

  // 副位钺（主位为御=1）累计 650 伤害 -> 回合末应抽 2 次控场（余数保留 50）
  const b2 = createBattle({seed: 104, mode: 'experimental', teams: [[plain(), dihuang()], [plain()]]}, data);
  const dh = b2.teams[0][1]; // 非首发 -> 主位=御(1)
  const target = b2.fighters[1];
  dh.traitState['dihuang:dmgAcc'] = {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 650};
  let rngCalls = 0;
  const seq = [0.0, 0.0, 0.5, 0.0]; // 2 次选不同控制状态 + 持续回合 roll
  PRIMITIVES.dihuangTurnEnd({}, {
    approx: false, state: b2, self: dh, foe: target, side: 0,
    log: () => {}, blocksStatus: () => false,
    random: () => seq[rngCalls++ % seq.length],
  });
  assert.equal(dh.traitState['dihuang:dmgAcc'].n, 50, '650 % 300 应余 50');
  assert.ok(target.statuses.length >= 2, `累计 650 伤应触发 2 次控场判定，实际挂上 ${target.statuses.length} 个异常`);
});

test('Fix #3: 4800 无极圣武「英雄之耀」按队友特性/魂印判定，干净 +1、含 <=50% 异常特性 -1', () => {
  // 3 个干净队友（即使携带概率控技能 15877 也不算脏）+ 2 个接触毒特性队友（zhanli / jingdian）-> 3 - 2 = 1 层
  const cleanWithStatusMove = () => cfg(4762, null, [15877, 37912, 29047, 29048, 37914], {
    characteristic: 'jianying',
    stats: {hp: 1000, atk: 300, def: 200, spAtk: 300, spDef: 200, spd: 250},
  });
  const dirtyZhanli = plain({characteristic: 'zhanli'});
  const dirtyJingdian = plain({characteristic: 'jingdian'});
  const b = createBattle({
    seed: 105,
    mode: 'experimental',
    teams: [[wuji(), cleanWithStatusMove(), cleanWithStatusMove(), cleanWithStatusMove(), dirtyZhanli, dirtyJingdian], [plain()]],
  }, data);
  assert.equal(heroGloryLayers(b.fighters[0]), 1, '3 干净 + 2 脏特性应为 3 - 2 = 1 层英雄之耀');

  // 5 个全干净队友 -> 5 层上限
  const bClean = createBattle({
    seed: 106,
    mode: 'experimental',
    teams: [[wuji(), cleanWithStatusMove(), cleanWithStatusMove(), cleanWithStatusMove(), cleanWithStatusMove(), cleanWithStatusMove()], [plain()]],
  }, data);
  assert.equal(heroGloryLayers(bClean.fighters[0]), 5, '5 个干净特性队友应获得 5 层英雄之耀');
});

test('Fix #4: 13311 圣光灵神 SP 场下穿透不被 primitives.inflict 短路，且可穿透 3291 星皇 100% 粉伤抗性', () => {
  // 4a. primitives.inflict 面对 resistImmuneTurns > 0：无穿透被拦截，带 _shenhunIgnoreStatus 可穿透
  const victim = {name: '目标', hp: 1000, maxHp: 1000, effects: [], statuses: [], resistImmuneTurns: 2};
  const srcNormal = {name: '攻方', hp: 1000, maxHp: 1000, effects: [], statuses: []};
  assert.equal(hasStatusImmunity(victim), true);
  const okBlocked = PRIMITIVES.inflict(
    {op: 'inflict', target: 'foe', status: '麻痹', chance: 100},
    {approx: false, self: srcNormal, foe: victim, log: () => {}, random: () => 0.1, blocksStatus: () => false},
  );
  assert.equal(okBlocked, false, '无 13311 穿透时应被抗性免疫窗拦截');

  const srcPierce = {name: '攻方', hp: 1000, maxHp: 1000, effects: [], statuses: [], _shenhunIgnoreStatus: true};
  const okPierced = PRIMITIVES.inflict(
    {op: 'inflict', target: 'foe', status: '麻痹', chance: 100},
    {approx: false, self: srcPierce, foe: victim, log: () => {}, random: () => 0.1, blocksStatus: () => false},
  );
  assert.equal(okPierced, true, '带 _shenhunIgnoreStatus 应穿透 resistImmuneTurns 成功附加麻痹');
  assert.ok(victim.statuses.some(s => s.id === 5));

  // 4b. 场下 13311 移除 percent 记录后，在场队友对 3291 星皇附加百分比伤害应穿透 100% 粉抗
  const bNoSp = createBattle({seed: 107, mode: 'experimental', teams: [[plain()], [xinghuang()]]}, data);
  const bWithSp = createBattle({seed: 107, mode: 'experimental', teams: [[plain(), shenhunSp()], [xinghuang()]]}, data);
  const sh = ensureShenhunState(bWithSp, 0);
  sh.items = sh.items.filter(x => x !== 'percent');
  sh.removed.push('percent');

  // 通过 stepBattle 触发 13311 场下粉伤穿透（使用带固定/百分比附加的光环或直接经由 engine damage）
  bNoSp.fighters[0].effects.push({id: 9801, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'self', spec: {op: 'endPink', amount: 200, channel: 'percent'}});
  bWithSp.fighters[0].effects.push({id: 9801, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'self', spec: {op: 'endPink', amount: 200, channel: 'percent'}});
  // 也直接用 4766 邪之道/任意技能粉伤测试：直接选一个带百分比伤害的技能或调用 stepBattle
  const rNoSp = stepBattle(bNoSp, [wait, wait], data);
  const rWithSp = stepBattle(bWithSp, [wait, wait], data);
  // 进一步直接验证带百分比伤害技能 (4766 魂印用技能附 1/6 百分比伤害) 对 3291 的穿透差异
  const gaia4766 = cfg(4766, 'effectIcon:1967', [37909, 29045, 29046, 37910, 37911], {
    stats: {hp: 1200, atk: 450, def: 350, spAtk: 200, spDef: 350, spd: 500},
  });
  const bGNo = createBattle({seed: 108, mode: 'experimental', teams: [[gaia4766], [xinghuang()]]}, data);
  const bGYes = createBattle({seed: 108, mode: 'experimental', teams: [[gaia4766, shenhunSp()], [xinghuang()]]}, data);
  const sh2 = ensureShenhunState(bGYes, 0);
  sh2.items = sh2.items.filter(x => x !== 'percent');
  sh2.removed.push('percent');
  const hp0No = bGNo.fighters[1].hp;
  const hp0Yes = bGYes.fighters[1].hp;
  const outNo = stepBattle(bGNo, [29045, wait], data);   // 属性技 -> 仅触发 4766 魂印 1/6 百分比伤害
  const outYes = stepBattle(bGYes, [29045, wait], data);
  assert.equal(outNo.fighters[1].hp, hp0No, '无 13311 穿透时 3291 应免疫 1/6 百分比伤害');
  assert.ok(outYes.fighters[1].hp < hp0Yes, `有 13311 场下穿透时应击穿 3291 100% 粉伤抗性 (before=${hp0Yes}, after=${outYes.fighters[1].hp})`);
  void rNoSp; void rWithSp;
});

test('Fix #5: 4995 玄武后手粉伤被护罩全额吸收时不误判免疫；先手仅对手最低 PP 已为 0 时触发回满 PP 与八方真武帝（1->0 不触发）', () => {
  // 5a. 后手分支：对手无免粉，但带 1000 护罩吸收全部百分比伤害 -> 不应石化、不应获得八方真武帝
  const b = createBattle({seed: 109, mode: 'experimental', fighters: [xuanwu(), plain()]}, data);
  const xw = b.fighters[0];
  const foe = b.fighters[1];
  xw.hp = xw.maxHp - 300;
  foe.barrier = 1000;
  const ctxPost = {
    approx: false, state: b, self: xw, foe, side: 0,
    log: () => {}, random: () => 0.1, blocksStatus: () => false,
    heal: (t, n) => { const g = Math.min(t.maxHp - t.hp, Math.floor(n)); t.hp += g; return g; },
    applyPink: (_t, n) => Math.floor(n),
    damage: (t, n, meta) => {
      if ((meta?.channel === 'percent' || meta?.channel === 'fixed') && (t.barrier ?? 0) > 0) {
        const absorb = Math.min(t.barrier, Math.floor(n));
        t.barrier -= absorb;
        const rem = Math.floor(n) - absorb;
        const d = Math.min(t.hp, rem);
        t.hp -= d;
        return d;
      }
      const d = Math.min(t.hp, Math.floor(n));
      t.hp -= d;
      return d;
    },
  };
  onFoeSkillCompleteB4B(ctxPost, false);
  assert.ok(foe.barrier < 1000, '护罩应吸收了玄武后手百分比伤害');
  assert.equal(foe.statuses.some(s => s.id === 9), false, '护罩承伤不是免疫百分比伤害，不应石化对手');
  assert.equal(hasBafangZhenwudi(xw), false, '护罩承伤不应误触 2 回合八方真武帝');

  // 5b. 先手分支：对手最低 PP 技能为 1 -> 仅扣至 0，不触发回满 PP 与八方真武帝（M21 T11 / 133614_11 T23/T31 实证）
  const b2 = createBattle({seed: 110, mode: 'experimental', fighters: [xuanwu(), plain()]}, data);
  b2.fighters[1].moves[0].pp = 1;
  b2.fighters[0].moves[0].pp = 1;
  onFoeSkillCompleteB4B({
    approx: false, state: b2, self: b2.fighters[0], foe: b2.fighters[1], side: 0,
    log: () => {}, random: () => 0.1, blocksStatus: () => false,
  }, true);
  assert.equal(b2.fighters[1].moves[0].pp, 0, '对手最低 PP 技能应被扣至 0');
  assert.equal(b2.fighters[0].moves[0].pp, 1, '1->0 时玄武不应触发回满 PP');
  assert.equal(hasBafangZhenwudi(b2.fighters[0]), false, '1->0 时玄武不应获得八方真武帝');

  // 5c. 再次触发（对手最低 PP 技能原本已为 0）-> 回满玄武全部 PP 并获 2 回合八方真武帝（133614_11 T20/T24 实证）
  onFoeSkillCompleteB4B({
    approx: false, state: b2, self: b2.fighters[0], foe: b2.fighters[1], side: 0,
    log: () => {}, random: () => 0.1, blocksStatus: () => false,
  }, true);
  assert.equal(b2.fighters[0].moves[0].pp, b2.fighters[0].moves[0].maxPp, '原本已为 0 时玄武应回满全部 PP');
  assert.equal(hasBafangZhenwudi(b2.fighters[0]), true, '原本已为 0 时玄武应获得 2 回合八方真武帝');
});

test('Fix #6: 4903 帝录天锋低血 0 攻伤反吸以对手当前体力 100% 实时判定结算（帝录天锋.md L31/L159）', () => {
  const dilu = cfg(4903, 'effectIcon:2090', [38391, 29351, 29352, 38392, 38393], {
    stats: {hp: 1000, atk: 200, def: 300, spAtk: 450, spDef: 300, spd: 300},
  });
  const b = createBattle({seed: 111, mode: 'experimental', fighters: [dilu, plain()]}, data);
  const self = b.fighters[0];
  const foe = b.fighters[1];
  self.hp = 300; // 实时低于 1/2（无需 turnStart 缓存）
  b.round = 1;
  foe.maxHp = 1000;
  foe.hp = 400; // 残血 400，带 35% 百分比抗性：按当前体力 100% 结算，400*65%=260，对手残 140
  let rawReq = 0;
  PRIMITIVES.diluAfterAttack({}, {
    approx: false, state: b, self, foe, side: 0, dealt: 0,
    log: () => {},
    applyPink: (_t, n) => { rawReq = Math.floor(n); return Math.floor(n * 0.65); },
    damage: (t, n) => { const d = Math.min(t.hp, Math.floor(n)); t.hp -= d; return d; },
    heal: (t, n) => { const g = Math.min(t.maxHp - t.hp, Math.floor(n)); t.hp += g; return g; },
  });
  assert.equal(rawReq, 400, '反吸基础量应为对手当前体力 400（帝录天锋.md L31/L159）');
  assert.equal(foe.hp, 140, '按当前体力 100% × 65% 扣 260 后对手应剩余 140');
});

test('Fix #7: 4000 薇尔诗末位存活对手用属性技也回 PP，且在场期间队友阵亡状态实时更新', () => {
  const b = createBattle({
    seed: 112,
    mode: 'experimental',
    teams: [[weiershi(), plain()], [plain()]],
  }, data);
  const w = b.fighters[0];
  w.moves[0].pp = 1;
  const hpItem = {type: 'item', item: 'hp'};
  // 对手使用属性技能 20001 -> 薇尔诗末位存活仍应恢复全技能 1 PP
  const r1 = stepBattle(b, [hpItem, 20001], data);
  assert.equal(r1.fighters[0].moves[0].pp, 2, '对手使用属性技能后，末位存活的薇尔诗应全技能 +1 PP');

  // 在场期间末位队友阵亡 -> 实时切换为免疫固伤且不再回 PP
  r1.teams[0][1].hp = 0;
  const modCtx = {self: r1.fighters[0], foe: r1.fighters[1], state: r1, side: 0, channel: 'fixed', incomingMul: 1};
  PRIMITIVES.weiershiDamageBlock({}, modCtx);
  assert.equal(modCtx.incomingMul, 0, '末位队友阵亡后应实时免疫固定伤害');

  r1.fighters[0].moves[0].pp = 1;
  const r2 = stepBattle(r1, [hpItem, 20001], data);
  assert.equal(r2.fighters[0].moves[0].pp, 1, '末位队友阵亡后对手用技能不再回复 PP');
});

test('Fix #8: 4946 万霆雷伊残血仅消护盾不消护罩；4186 乔特鲁德金祖免死读登场缓存阈值', () => {
  // 8a. 4946 残血回满仅消护盾不消护罩
  const b1 = createBattle({seed: 113, mode: 'experimental', fighters: [leiyi(), plain()]}, data);
  const ly = b1.fighters[0];
  const foe = b1.fighters[1];
  ly.hp = 200; // < maxHp/3
  foe.shield = 500;
  foe.barrier = 600;
  PRIMITIVES.leiyiBattlePhaseEnd({}, {
    approx: false, state: b1, self: ly, foe, side: 0,
    log: () => {}, clearRound: () => {},
  });
  assert.equal(foe.shield, 0, '4946 残血回满应消除对手护盾');
  assert.equal(foe.barrier, 600, '4946 残血回满不应消除对手护罩');

  // 8b. 4186 金祖免死读登场缓存 qiao:entryShield（避免在场期间队友死亡导致阈值漂移）
  const b2 = createBattle({
    seed: 114,
    mode: 'experimental',
    teams: [[qiao(), plain()], [plain()]],
  }, data);
  const q = b2.fighters[0];
  const cached = q.traitState['qiao:entryShield']?.n;
  assert.equal(cached, 400, '2 活宠 + 金祖 + 玄源 = 400 登场护盾');
  // 队友在场下阵亡（若重算会降为 300），承受 350 点致死伤（<= 400）不应触发金祖免死
  b2.teams[0][1].hp = 0;
  const survCtx = {approx: false, state: b2, self: q, side: 0, damageAmount: 350, surviveKeep: 0, log: () => {}};
  const triggered = PRIMITIVES.qiao2028SurviveLethal({}, survCtx);
  assert.equal(triggered, false, '350 <= 登场缓存阈值 400，不应触发金祖免死');
  assert.equal(q.traitState['qiao:jinzu'].a, 1, '金祖之龍应保持存活');
});
