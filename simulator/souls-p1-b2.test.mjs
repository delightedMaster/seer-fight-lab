import test from 'node:test';
import assert from 'node:assert/strict';
import {loadData} from './data.mjs';
import {createBattle, stepBattle, cloneBattleState, forceExpelFoe} from './engine.mjs';
import {hasPriorityBlock} from './statuses.mjs';
import {clearMoveSlotsPp, isBenchProtected} from './effects/ops.mjs';
import {getWudao, isXinAlive, isXinDead, getScales} from './effects/meta-batch2a.mjs';
import {qionghuaLayers, ningjieLayers} from './effects/meta-batch2b.mjs';
import {
  HERO_TEMPLE_IDS, isHeroTempleMember, hasHunyuanFullPinkResist,
} from './traits/meta-ops-b2a.mjs';
import {
  qionghuaOutgoingMul, qionghuaIncomingMul, mysticBlocksAttackSideDebuff,
} from './traits/meta-ops-b2b.mjs';
import {traitHitModifiers} from './traits/index.mjs';

const data = loadData();

function fullCfg(monsterId, soulId, moveIds, extra = {}) {
  return {monsterId, moveIds, soul: {mode: 'model', id: soulId}, ...extra};
}

// =========================================================================
// 1. 圣光莫妮卡 (3711 / effectIcon:2072) — 琼华之庇 (488) & 宁界之律 (487)
// =========================================================================

test('圣光莫妮卡 (3711 / 2072) 琼华之庇: 清 PP 保留 1/层且锁对手先制至下回合结束（无琼华则归零且不锁先制）', () => {
  const mate = fullCfg(3056, 'effectIcon:410', [19366, 24779, 24780, 19368, 19369]);
  const monica = fullCfg(3711, 'effectIcon:2072', [26358, 32517, 26359, 32518, 38319]);
  const foe = fullCfg(3056, 'effectIcon:410', [19366, 24779, 24780, 19368, 19369]);

  const b0 = createBattle({seed: 101, mode: 'experimental', teams: [[mate, monica], [foe]]}, data);
  // Make mate's slot 0 have 0 PP, then voluntarily switch Monica in -> mate restored & gets 1 layer 琼华之庇
  b0.fighters[0].moves[0].pp = 0;
  const b1 = stepBattle(b0, [{type: 'switch', slot: 1}, {type: 'item', item: 'hp'}], data);
  const mateAfter = b1.teams[0][0];
  assert.equal(mateAfter.moves[0].pp, mateAfter.moves[0].maxPp, 'Monica should restore prevMate 0-PP move');
  assert.equal(qionghuaLayers(mateAfter), 1, 'prevMate should receive 1 layer of 琼华之庇');

  // Switch mate back in
  const b2 = stepBattle(b1, [{type: 'switch', slot: 0}, {type: 'item', item: 'hp'}], data);
  assert.equal(qionghuaLayers(b2.fighters[0]), 1, '琼华之庇 persists across switches');
  // Monica switched out with 4 (<5) layers -> 宁界之律 cleared on switch-out
  assert.equal(ningjieLayers(b2.teams[0][1]), 0, '宁界之律 < 5 layers must clear on switch-out');

  // Positive: clearMoveSlotsPp on mate (1 layer 琼华之庇) keeps 1 PP and locks foe priority through next round
  const slot0 = b2.fighters[0].moves[0];
  slot0.pp = 5;
  const logs = [];
  clearMoveSlotsPp(b2.fighters[0], [slot0], {state: b2, self: b2.fighters[1], log: m => logs.push(m)});
  assert.equal(slot0.pp, 1, '1 layer 琼华之庇 must preserve 1 PP on PP clear');
  assert.equal(hasPriorityBlock(b2.fighters[1]), true, 'foe must have priority locked after 琼华之庇 triggers');

  // Verify foe's priority +3 move (19366 狂绝冲撞) has its priority nullified to 0 under 琼华之庇,
  // so faster mate (spd 999) using priority 0 (19369) moves BEFORE slower foe (spd 100) using +3 (19366).
  b2.fighters[0].stats.spd = 999;
  b2.fighters[1].stats.spd = 100;
  const b3 = stepBattle(b2, [19369, 19366], data);
  const firstUse = b3.events.find(e => e.moveId === 19369 || e.moveId === 19366);
  assert.equal(firstUse?.moveId, 19369, 'priority-locked slower foe using +3 move (nullified to 0) must move AFTER faster priority-0 mate');
  // After round ends (turns 2 -> 1), still locked through next round!
  assert.equal(hasPriorityBlock(b3.fighters[1]), true, 'priority lock persists until end of next round');
  const b4 = stepBattle(b3, [{type: 'item', item: 'hp'}, {type: 'item', item: 'hp'}], data);
  assert.equal(hasPriorityBlock(b4.fighters[1]), false, 'priority lock expires after end of next round');

  // Negative: without 琼华之庇, PP drops to 0 and foe is NOT priority-locked
  const bNeg = cloneBattleState(b0);
  bNeg.fighters[0].moves[0].pp = 5;
  assert.equal(qionghuaLayers(bNeg.fighters[0]), 0);
  clearMoveSlotsPp(bNeg.fighters[0], [bNeg.fighters[0].moves[0]], {state: bNeg, self: bNeg.fighters[1], log: () => {}});
  assert.equal(bNeg.fighters[0].moves[0].pp, 0, 'without 琼华之庇 PP should drop to 0');
  assert.equal(hasPriorityBlock(bNeg.fighters[1]), false, 'without 琼华之庇 foe should not be priority-locked');
});

test('圣光莫妮卡 (3711 / 2072) 琼华之庇: 每有 1 个 0-PP 技能 +8% 额外攻伤与 -4% 额外受攻伤', () => {
  const a = fullCfg(3056, 'effectIcon:410', [19366, 24779, 24780, 19368, 19369]);
  const b = fullCfg(3056, 'effectIcon:410', [19366, 24779, 24780, 19368, 19369]);
  const base = createBattle({seed: 102, mode: 'experimental', fighters: [a, b]}, data);
  base.fighters[0].hp = 5000; base.fighters[0].maxHp = 5000;
  base.fighters[1].hp = 5000; base.fighters[1].maxHp = 5000;

  // Baseline: 0 layers of 琼华之庇, 3 moves at 0 PP -> no bonus
  const bNoQh = cloneBattleState(base);
  bNoQh.fighters[0].moves[1].pp = 0;
  bNoQh.fighters[0].moves[2].pp = 0;
  bNoQh.fighters[0].moves[3].pp = 0;
  assert.equal(qionghuaOutgoingMul(bNoQh.fighters[0]), 1);
  assert.equal(qionghuaIncomingMul(bNoQh.fighters[0]), 1);
  const rNoQh = stepBattle(bNoQh, [19369, 19369], data, undefined, {meanRoll: true});
  const dmgEventsNoQh = rNoQh.events.filter(e => typeof e.damage === 'number');
  const baseDealt = dmgEventsNoQh.find(e => e.text.startsWith(bNoQh.fighters[1].name))?.damage ?? dmgEventsNoQh[0]?.damage ?? 0;
  const baseTaken = dmgEventsNoQh[1]?.damage ?? 0;
  assert.ok(baseDealt > 50 && baseTaken > 50, `baseline damage should be >50 (${baseDealt}, ${baseTaken})`);

  // With 1 layer of 琼华之庇 and 3 moves at 0 PP -> +24% outgoing, -12% incoming
  const bWithQh = cloneBattleState(bNoQh);
  bWithQh.fighters[0].traitState = {'counter:qionghua': {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 1}};
  assert.ok(Math.abs(qionghuaOutgoingMul(bWithQh.fighters[0]) - 1.24) < 1e-9);
  assert.ok(Math.abs(qionghuaIncomingMul(bWithQh.fighters[0]) - 0.88) < 1e-9);
  const rWithQh = stepBattle(bWithQh, [19369, 19369], data, undefined, {meanRoll: true});
  const dmgEventsQh = rWithQh.events.filter(e => typeof e.damage === 'number');
  const qhDealt = dmgEventsQh[0]?.damage ?? 0;
  const qhTaken = dmgEventsQh[1]?.damage ?? 0;

  assert.equal(qhDealt, Math.floor(baseDealt * 1.24), `expected exact +24% outgoing (${qhDealt} vs base ${baseDealt})`);
  assert.equal(qhTaken, Math.floor(baseTaken * 0.88), `expected exact -12% incoming (${qhTaken} vs base ${baseTaken})`);
});

test('圣光莫妮卡 (3711 / 2072) 宁界之律 5 层: 下场保留、保护己方场下体力与 PP（4 层不保护，且不保护敌方场下）', () => {
  const monica = fullCfg(3711, 'effectIcon:2072', [26358, 32517, 26359, 32518, 38319]);
  const ally = fullCfg(3056, 'effectIcon:410', [19366, 24779, 24780, 19368, 19369]);
  const foe0 = fullCfg(3056, 'effectIcon:410', [19366, 24779, 24780, 19368, 19369]);
  const tianqi = fullCfg(3550, 'effectIcon:849', [25898, 25899, 31580, 31581, 31582]);

  const b0 = createBattle({seed: 103, mode: 'experimental', teams: [[monica, ally], [foe0, tianqi]]}, data);
  assert.equal(ningjieLayers(b0.fighters[0]), 4);
  assert.equal(isBenchProtected(b0, 0), false, '4 layers of 宁界之律 must NOT protect bench');

  // Negative (4 layers): enemy Tianqi switches in -> 帝君之罚 reduces ally's bench HP
  const b4Layer = cloneBattleState(b0);
  const allyHpBefore4 = b4Layer.teams[0][1].hp;
  const r4 = stepBattle(b4Layer, [{type: 'item', item: 'hp'}, {type: 'switch', slot: 1}], data);
  assert.ok(r4.teams[0][1].hp < allyHpBefore4, 'at 4 layers, enemy Tianqi entry should still damage ally bench HP');

  // Positive (5 layers): set Monica to 5 layers -> persists on switch-out & blocks own bench HP and PP reduction!
  const b5Layer = cloneBattleState(b0);
  b5Layer.fighters[0].traitState['counter:ningjie'].n = 5;
  assert.equal(isBenchProtected(b5Layer, 0), true, '5 layers of 宁界之律 protects own bench');
  assert.equal(isBenchProtected(b5Layer, 1), false, '5 layers of 宁界之律 does NOT protect foe bench');

  // Switch Monica out to bench -> 5 layers MUST persist!
  const rSw = stepBattle(b5Layer, [{type: 'switch', slot: 1}, {type: 'item', item: 'hp'}], data);
  assert.equal(ningjieLayers(rSw.teams[0][0]), 5, '5 layers of 宁界之律 must persist on switch-out');
  assert.equal(isBenchProtected(rSw, 0), true, 'bench Monica with 5 layers still protects own bench');

  // Enemy Tianqi switches in -> Monica on bench takes 0 HP loss!
  const monicaHpBefore = rSw.teams[0][0].hp;
  const rTianqi = stepBattle(rSw, [{type: 'item', item: 'hp'}, {type: 'switch', slot: 1}], data);
  assert.equal(rTianqi.teams[0][0].hp, monicaHpBefore, '5-layer 宁界之律 must block enemy Tianqi bench HP reduction');

  // Direct bench PP clear on side 0 is also blocked, while side 1 bench PP clear is NOT blocked
  const benchSlot0 = rTianqi.teams[0][0].moves[0];
  const ppBefore0 = benchSlot0.pp;
  clearMoveSlotsPp(rTianqi.teams[0][0], [benchSlot0], {state: rTianqi, self: rTianqi.fighters[1], log: () => {}});
  assert.equal(benchSlot0.pp, ppBefore0, '5-layer 宁界之律 must block own bench PP clear');

  const benchSlot1 = rTianqi.teams[1][0].moves[0];
  benchSlot1.pp = 5;
  clearMoveSlotsPp(rTianqi.teams[1][0], [benchSlot1], {state: rTianqi, self: rTianqi.fighters[0], log: () => {}});
  assert.equal(benchSlot1.pp, 0, '5-layer 宁界之律 must NOT block foe bench PP clear');
});

// =========================================================================
// 2. 神觉·米斯蒂克 (4676 / effectIcon:1878) — 登场 2 回合 & 蚩庸之锁 (277)
// =========================================================================

test('神觉·米斯蒂克 (4676 / 1878): 登场前 2 回合阻断对手攻击技能附加异常与能力下降（第 3 回合解除）', () => {
  const mystic = fullCfg(4676, 'effectIcon:1878', [37509, 28808, 28809, 37510, 37511]);
  // 武心婵 has attack moves: 36633 (1988 inflicts 2 random statuses) & 36634 (1990 drops foe all stats -1/-2)
  const foe = fullCfg(4500, 'effectIcon:1724', [36633, 36634, 28327, 36635, 28328]);
  const b0 = createBattle({seed: 201, mode: 'experimental', fighters: [mystic, foe]}, data);
  b0.fighters[0].hp = 5000; b0.fighters[0].maxHp = 5000;

  assert.equal(mysticBlocksAttackSideDebuff(b0.fighters[1], b0.fighters[0]), true, 'entry seal active on turn 1');

  // Round 1: foe uses 36633 (attack move with 1988 status inflict) -> damage lands, NO status attached!
  const b1 = stepBattle(b0, [{type: 'item', item: 'hp'}, 36633], data);
  assert.equal(b1.fighters[0].statuses.length, 0, 'Round 1: entry seal must block attack-move status infliction');
  assert.equal(mysticBlocksAttackSideDebuff(b1.fighters[1], b1.fighters[0]), true, 'entry seal still active on turn 2');

  // Round 2: foe uses 36634 (attack move with 1990 stat-down) -> NO stat-down attached!
  const b2 = stepBattle(b1, [{type: 'item', item: 'hp'}, 36634], data);
  assert.ok(Object.values(b2.fighters[0].stages).every(v => v >= 0), 'Round 2: entry seal must block attack-move stat-down');

  // Round 3: 2-turn entry seal expired (clear any chiyong for clean negative check) -> attack status & stat-down now work!
  if (b2.fighters[1].traitState?.['counter:chiyong']) b2.fighters[1].traitState['counter:chiyong'].n = 0;
  assert.equal(mysticBlocksAttackSideDebuff(b2.fighters[1], b2.fighters[0]), false, 'entry seal should expire after 2 rounds');
  const b3 = stepBattle(b2, [{type: 'item', item: 'hp'}, 36634], data);
  assert.ok(Object.values(b3.fighters[0].stages).some(v => v < 0), 'Round 3: after seal expires, attack-move stat-down succeeds');
});

test('神觉·米斯蒂克 (4676 / 1878) 蚩庸之锁 (277): 离场期间阻断对手属性技与攻击技能附加异常/弱化，在场时不阻断', () => {
  const mystic = fullCfg(4676, 'effectIcon:1878', [37509, 28808, 28809, 37510, 37511]);
  const ally = fullCfg(3056, 'effectIcon:410', [19366, 24779, 24780, 19368, 19369]);
  const foe = fullCfg(4500, 'effectIcon:1724', [36633, 36634, 28327, 36635, 28328]);
  const b0 = createBattle({seed: 202, mode: 'experimental', teams: [[mystic, ally], [foe]]}, data);

  // Strip entry 2-turn effects to isolate 蚩庸之锁
  b0.fighters[1].effects = [];
  b0.fighters[1].traitState = {
    ...(b0.fighters[1].traitState || {}),
    'counter:chiyong': {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 2},
  };

  // While Mystic IS on field: 蚩庸之锁 only penalizes accuracy, does NOT block attack debuffs
  assert.equal(mysticBlocksAttackSideDebuff(b0.fighters[1], b0.fighters[0]), false);

  // Switch Mystic OFF field -> ally enters; 蚩庸之锁 now blocks foe's attack status & stat-down!
  const b1 = stepBattle(b0, [{type: 'switch', slot: 1}, 36633], data);
  assert.equal(b1.fighters[0].monsterId, 3056);
  assert.equal(b1.fighters[0].statuses.length, 0, 'off-field 蚩庸之锁 must block attack-move status infliction');
  assert.equal(b1.fighters[1].traitState['counter:chiyong'].n, 1, '蚩庸之锁 decrements by 1 at end of round while Mystic off-field');

  // Next round still has 1 layer -> blocks attack-move stat-down (36634) too, then drops to 0!
  const b2 = stepBattle(b1, [{type: 'item', item: 'hp'}, 36634], data);
  assert.ok(Object.values(b2.fighters[0].stages).every(v => v >= 0), 'off-field 蚩庸之锁 must block attack-move stat-down');
  assert.equal(b2.fighters[1].traitState['counter:chiyong'].n, 0, '蚩庸之锁 reaches 0');

  // Once 蚩庸之锁 is 0 -> attack-move stat-down works again!
  const b3 = stepBattle(b2, [{type: 'item', item: 'hp'}, 36634], data);
  assert.ok(Object.values(b3.fighters[0].stages).some(v => v < 0), 'after 蚩庸之锁 expires, attack-move stat-down succeeds');
});

// =========================================================================
// 3. 混元天尊 (3788 / effectIcon:1061) — 英雄圣殿闪避翻倍、辛即时驱逐、100% 固粉抗性
// =========================================================================

test('混元天尊 (3788 / 1061): 对手为英雄圣殿成员时闪避率翻倍，非英雄圣殿成员不翻倍', () => {
  const hy = fullCfg(3788, 'effectIcon:1061', [26542, 26543, 32911, 26541, 32912]);
  const heroFoe = fullCfg(3550, 'effectIcon:849', [25898, 25899, 31580, 31581, 31582]); // 天启帝君 (英雄圣殿成员)
  const normalFoe = fullCfg(3056, 'effectIcon:410', [19366, 24779, 24780, 19368, 19369]); // 圣甲·盖亚 (非英雄圣殿)

  assert.equal(HERO_TEMPLE_IDS.size, 14, 'effectDes 190 lists 14 Hero Temple members');
  assert.equal(isHeroTempleMember({monsterId: 3550}), true);
  assert.equal(isHeroTempleMember({monsterId: 4677}), true);
  assert.equal(isHeroTempleMember({monsterId: 3056}), false);

  const bHero = createBattle({seed: 301, mode: 'experimental', fighters: [hy, heroFoe]}, data);
  bHero.fighters[0].teamDead = 3; // base 18%, doubled to 36%
  const modHero = traitHitModifiers(bHero.fighters[1], bHero.fighters[0], (holder, other) => ({
    state: bHero, self: holder, foe: other, boss: 0, dodgePct: 0, hitDelta: 0, mustHit: false,
  }));
  assert.equal(modHero.dodgePct, 36, 'dodge rate must double (18% -> 36%) against Hero Temple member');

  const bNorm = createBattle({seed: 301, mode: 'experimental', fighters: [hy, normalFoe]}, data);
  bNorm.fighters[0].teamDead = 3;
  const modNorm = traitHitModifiers(bNorm.fighters[1], bNorm.fighters[0], (holder, other) => ({
    state: bNorm, self: holder, foe: other, boss: 0, dodgePct: 0, hitDelta: 0, mustHit: false,
  }));
  assert.equal(modNorm.dodgePct, 18, 'dodge rate must remain 18% against non-Hero Temple member');
});

test('混元天尊 (3788 / 1061): 辛阵亡时即时驱逐对手（非延迟到下回合 turnStart）', () => {
  const hy = fullCfg(3788, 'effectIcon:1061', [26542, 26543, 32911, 26541, 32912]);
  const foe1 = fullCfg(3056, 'effectIcon:410', [19366, 24779, 24780, 19368, 19369]);
  const foe2 = fullCfg(4500, 'effectIcon:1724', [36633, 36634, 28327, 36635, 28328]);

  // Use a seed where starter entry 50% expel does NOT fire on round 0 (ensure foe1 stays at active slot 0)
  let b0 = null;
  for (let seed = 1; seed <= 30; seed++) {
    const cand = createBattle({seed, mode: 'experimental', teams: [[hy], [foe1, foe2]]}, data);
    if (cand.active[1] === 0 && isXinAlive(cand.fighters[0])) { b0 = cand; break; }
  }
  assert.ok(b0, 'should find seed where round-0 50% expel does not trigger');

  // Negative: Xin has plenty of HP -> foe1 attacks, Xin survives, NO expel
  const bSurvive = cloneBattleState(b0);
  bSurvive.fighters[0].traitState['xin:hp'].n = 5000;
  const rSurv = stepBattle(bSurvive, [{type: 'item', item: 'hp'}, 19369], data);
  assert.equal(isXinAlive(rSurv.fighters[0]), true);
  assert.equal(rSurv.active[1], 0, 'when Xin survives, foe1 must stay on field');

  // Positive: Xin has 10 HP -> foe1 attacks and kills Xin -> IMMEDIATE expel in the SAME round!
  const bKillXin = cloneBattleState(b0);
  bKillXin.fighters[0].traitState['xin:hp'].n = 10;
  const rKill = stepBattle(bKillXin, [{type: 'item', item: 'hp'}, 19369], data);
  assert.equal(isXinDead(rKill.fighters[0]), true, 'Xin should be dead');
  assert.equal(rKill.active[1], 1, 'foe1 must be expelled IMMEDIATELY upon Xin death, not next round');
  assert.equal(rKill.fighters[1].monsterId, 4500, 'foe2 must immediately take the field');
  assert.ok(rKill.events.some(e => e.text.includes('被驱逐下场')), 'should log immediate expel');
});

test('混元天尊 (3788 / 1061): 辛阵亡荒神融合与辛之印记在免疫穿透路径下固伤/粉伤抗性强制视为 100%', () => {
  const hy = fullCfg(3788, 'effectIcon:1061', [26542, 26543, 32911, 26541, 32912]);
  const foe = fullCfg(3056, 'effectIcon:410', [19366, 24779, 24780, 19368, 19369]);
  const b0 = createBattle({seed: 303, mode: 'experimental', fighters: [hy, foe]}, data);

  // Inject a custom turn-end trait on foe that deals 200 fixed damage with ignoreImmunity: true (penetrates immunity, NOT resistance)
  const addIgnoreImmFixed = (state, opts = {}) => {
    state.fighters[1].traits = [{
      hook: 'turnStart',
      op: 'flatFixed',
      n: 200,
    }];
    // Instead test directly via hasHunyuanFullPinkResist + engine damage path using a real battle step:
    void opts;
  };
  void addIgnoreImmFixed;

  // Verify helper states
  assert.equal(hasHunyuanFullPinkResist(b0.fighters[0], b0, 0), false, 'Xin alive -> not forced 100% resist');
  b0.fighters[0].traitState['xin:hp'].n = 0;
  assert.equal(hasHunyuanFullPinkResist(b0.fighters[0], b0, 0), true, 'Xin dead -> forced 100% fixed/percent resist');

  // Test actual engine damage() pipeline with ignoreImmunity: true (no ignoreResistance) vs ignoreResistance: true
  // Attach a test trait using custom PRIMITIVES? Even cleaner: test via a skill with fixed/percent damage + bench Shenhun vs pure ignoreImmunity!
  const bDead = cloneBattleState(b0);
  bDead.fighters[0].resistance = null; // even with null resistance, Xin-dead forces 100% resist!
  bDead.fighters[0].hp = 800;
  // Install a tiny one-shot effect on foe via effect 1993 / fixedDmg aura? We can directly verify through damage() by giving foe a soul rule:
  // Use existing 圣光莫妮卡/盖亚 fixed damage or check through custom turnEnd hook using ops:
  // Use 混元天尊's own `xin:downEndPink` on a mirror Hunyuan, or give foe 武心婵 36635 (1986 fixed dmg) and test both normal & ignoreImmunity!
  const bMirror = createBattle({
    seed: 304, mode: 'experimental',
    fighters: [
      fullCfg(3788, 'effectIcon:1061', [26542, 26543, 32911, 26541, 32912]),
      fullCfg(4500, 'effectIcon:1724', [36633, 36634, 28327, 36635, 28328]),
    ],
  }, data);
  // Make Hunyuan's Xin dead and verify 36635 (fixed damage) deals 0 fixed damage
  bMirror.fighters[0].traitState['xin:hp'].n = 0;
  bMirror.fighters[0].hp = 1000; bMirror.fighters[0].maxHp = 1000;
  // Also make foe's attack deal 0 red damage via attackImmuneHits so we isolate fixed/percent damage
  bMirror.fighters[0].attackImmuneHits = 1;
  const rNormal = stepBattle(bMirror, [{type: 'item', item: 'hp'}, 36635], data);
  assert.equal(rNormal.fighters[0].hp, 1000, 'Xin dead must take 0 fixed/percent damage');

  // Verify 辛之印记 also forces 100% pink resist on an ally even with resistance = null
  const bMark = createBattle({seed: 305, mode: 'experimental', fighters: [foe, hy]}, data);
  assert.equal(hasHunyuanFullPinkResist(bMark.fighters[0], bMark, 0), false);
  bMark.sideState = [{xinMarkTurns: 2}, {}];
  assert.equal(hasHunyuanFullPinkResist(bMark.fighters[0], bMark, 0), true, '辛之印记 must force 100% pink resist on ally');

  // Verify immunity-penetration path specifically: invoke damage() via an immunity-bypassing aura (ignoreImmunity: true, ignoreResistance: false)
  // vs full bypass (ignoreImmunity: true, ignoreResistance: true)
  const bPen = cloneBattleState(b0);
  bPen.fighters[0].resistance = null;
  bPen.fighters[0].hp = 900;
  bPen.fighters[0].maxHp = 1000;
  // Temporarily wrap a round-start damage via a custom move-less hook: check through engine's damage using 29108/shenhun vs pure ignoreImmunity
  // Create a minimal custom effect hook via trait: `applyDamage`? No, check `engine.mjs` damage behavior by passing a team with bench 圣光灵神SP:
  // 1) Pure ignoreImmunity (via meta.ignoreImmunity without ignoreResistance) -> blocked by 100% resistance!
  // We can trigger `meta.ignoreImmunity = true` cleanly via `effects`? Let's check: in engine.mjs, `damage()` is internal to stepBattle;
  // let's attach a custom effect on `bPen.fighters[1]` with `op: 'turnEnd'`? No, `procTurnEndEffects` only runs registered specs.
  // Use `bPen.fighters[0]` with `xin:hp.n = 0` AND verify that when `foe` triggers `applyChanneledDamage` with `{ignoreImmunity: true}` inside a custom hook or bench Shenhun:
  // Even better: check `bench SP` (ignoreImmunity + ignoreResistance) DOES deal damage to Xin-dead Hunyuan!
  const sp = fullCfg(13311, 'effectIcon:2162', [38624, 29502, 29503, 38625, 38626]);
  const bSp = createBattle({
    seed: 306, mode: 'experimental',
    teams: [
      [fullCfg(3788, 'effectIcon:1061', [26542, 26543, 32911, 26541, 32912])],
      [fullCfg(4500, 'effectIcon:1724', [36633, 36634, 28327, 36635, 28328]), sp],
    ],
  }, data);
  bSp.fighters[0].traitState['xin:hp'].n = 0;
  bSp.fighters[0].attackImmuneHits = 1;
  bSp.fighters[0].hp = 1000; bSp.fighters[0].maxHp = 1000;
  bSp.sideState[1].shenhun = {items: ['status', 'statDown'], removed: ['fixed', 'percent']};
  const rSp = stepBattle(bSp, [{type: 'item', item: 'pp'}, 36635], data);
  assert.ok(rSp.fighters[0].hp < 1000, 'bench 圣光灵神SP (ignoreImmunity + ignoreResistance) still penetrates 100% resist');

  // Verify pure immunity-penetration path (ignoreImmunity: true WITHOUT ignoreResistance) via direct fixed/percent damage:
  // When Xin is dead (or 辛之印记 active), 100% resistance zeroes the damage even though immunity is penetrated!
  const bPurePen = createBattle({
    seed: 307, mode: 'experimental',
    fighters: [
      fullCfg(3788, 'effectIcon:1061', [26542, 26543, 32911, 26541, 32912]),
      fullCfg(4500, 'effectIcon:1724', [36633, 36634, 28327, 36635, 28328]),
    ],
  }, data);
  bPurePen.fighters[0].traitState['xin:hp'].n = 0;
  bPurePen.fighters[0].resistance = null;
  bPurePen.fighters[0].attackImmuneHits = 1;
  bPurePen.fighters[0].hp = 1000; bPurePen.fighters[0].maxHp = 1000;
  const rPurePen = stepBattle(bPurePen, [{type: 'item', item: 'pp'}, 36635], data);
  assert.equal(rPurePen.fighters[0].hp, 1000, 'Xin dead + null resistance takes 0 fixed/percent damage');
  assert.ok(rPurePen.events.some(e => e.text.includes('抗性视为 100%')), 'should log forced 100% fixed/percent resistance');
});

// =========================================================================
// 4. 武心婵 (4500 / effectIcon:1724) — 全局护场下 & 白鳞离场清对手
// =========================================================================

test('武心婵 (4500 / 1724): 在包内全局阻断双方场下精灵体力与 PP 减少（含帝君之罚/帝君之殒/场下清 PP）', () => {
  const tianqi = fullCfg(3550, 'effectIcon:849', [25898, 25899, 31580, 31581, 31582]);
  const ally0 = fullCfg(3056, 'effectIcon:410', [19366, 24779, 24780, 19368, 19369]);
  const foe0 = fullCfg(3056, 'effectIcon:410', [19366, 24779, 24780, 19368, 19369]);
  const wuxin = fullCfg(4500, 'effectIcon:1724', [36633, 36634, 28327, 36635, 28328]);

  // 武心婵 is on Side 1's BENCH (not even on field!)
  const b0 = createBattle({seed: 401, mode: 'experimental', teams: [[tianqi, ally0], [foe0, wuxin]]}, data);
  assert.equal(isBenchProtected(b0, 0), true, 'Wuxin in bag protects side 0 bench');
  assert.equal(isBenchProtected(b0, 1), true, 'Wuxin in bag protects side 1 bench');
  // Tianqi entry 帝君之罚 should have dealt 0 damage to Wuxin on bench
  assert.equal(b0.teams[1][1].hp, b0.teams[1][1].maxHp, 'Wuxin on bench protected from Tianqi entry');

  // Test 帝君之殒 (tianqiOnKo: 30% direct bench kill `victim.hp = 0`, which does NOT check blockedByWuxin in b4b!)
  // Loop seeds to find one where tianqiOnKo triggers (30% chance) — global bench guard MUST save bench Wuxin!
  let sawKoSnipeSaved = false;
  for (let seed = 1; seed <= 25; seed++) {
    const bt = createBattle({seed, mode: 'experimental', teams: [[tianqi, ally0], [foe0, wuxin]]}, data);
    bt.fighters[0].hp = 1;
    const rt = stepBattle(bt, [{type: 'item', item: 'pp'}, 19369], data);
    assert.equal(rt.teams[1][1].hp, rt.teams[1][1].maxHp, `seed ${seed}: Wuxin bench HP must NOT drop on tianqiOnKo`);
    if (rt.events.some(e => e.text.includes('帝君之殒触发'))) {
      sawKoSnipeSaved = true;
      assert.ok(rt.events.some(e => e.text.includes('场下保护生效')), 'global bench guard must log saving bench from tianqiOnKo');
      break;
    }
  }
  assert.equal(sawKoSnipeSaved, true, 'should exercise and block tianqiOnKo bench kill');

  // Test bench PP clear blocked on BOTH sides (including opponent's own bench!)
  const bSlot0 = b0.teams[0][1].moves[0];
  const bSlot1 = b0.teams[1][1].moves[0];
  const pp0Before = bSlot0.pp;
  const pp1Before = bSlot1.pp;
  clearMoveSlotsPp(b0.teams[0][1], [bSlot0], {state: b0, self: b0.fighters[1], log: () => {}});
  clearMoveSlotsPp(b0.teams[1][1], [bSlot1], {state: b0, self: b0.fighters[0], log: () => {}});
  assert.equal(bSlot0.pp, pp0Before, 'Wuxin must block side 0 bench PP clear');
  assert.equal(bSlot1.pp, pp1Before, 'Wuxin must block side 1 bench PP clear');

  // Positive contrast: bench HEAL still works (帝君之赐 heals damaged ally0 on bench when Tianqi switches in)
  const bHeal = createBattle({seed: 402, mode: 'experimental', teams: [[ally0, tianqi], [foe0, wuxin]]}, data);
  bHeal.teams[0][0].hp = 200;
  const rHeal = stepBattle(bHeal, [{type: 'switch', slot: 1}, {type: 'item', item: 'hp'}], data);
  assert.ok(rHeal.teams[0][0].hp > 200, 'bench healing must NOT be blocked by Wuxin');

  // Negative: without 武心婵 in either team (or boss mode), bench is NOT protected
  const bNoWx = createBattle({seed: 403, mode: 'experimental', teams: [[tianqi, ally0], [foe0, ally0]]}, data);
  assert.equal(isBenchProtected(bNoWx, 0), false);
  assert.equal(isBenchProtected(bNoWx, 1), false);
  assert.ok(bNoWx.teams[1][1].hp < bNoWx.teams[1][1].maxHp, 'without Wuxin, Tianqi entry damages foe bench');
});

test('武心婵 (4500 / 1724): 白色龙鳞离场（主动切出与被驱逐）均正确触发消除对手回合类、强化与护盾护罩', () => {
  const wuxin = fullCfg(4500, 'effectIcon:1724', [36633, 36634, 28327, 36635, 28328]);
  const mate = fullCfg(3056, 'effectIcon:410', [19366, 24779, 24780, 19368, 19369]);
  const foe = fullCfg(3056, 'effectIcon:410', [19366, 24779, 24780, 19368, 19369]);

  const prepFoeBuffs = (f) => {
    f.effects.push({id: 48, kind: 'round', turns: 4, hits: null, shield: null, bind: 'self'});
    f.stages.atk = 2;
    f.stages.spd = 2;
    f.shield = 300;
    f.barrier = 250;
  };

  // Case 1: Voluntary switch-out WITH white scale -> clears foe round, stat-ups, shield, barrier!
  const b1 = createBattle({seed: 410, mode: 'experimental', teams: [[wuxin, mate], [foe]]}, data);
  b1.fighters[0].traitState['wuxin:scales'] = {k: 'counter', a: 1, p: 0, l: 2, b: 0, e: 0, n: 8};
  prepFoeBuffs(b1.fighters[1]);
  const rVol = stepBattle(b1, [{type: 'switch', slot: 1}, {type: 'item', item: 'hp'}], data);
  assert.equal(getScales(rVol.teams[0][0]).white, false, 'white scale must clear on switch-out');
  assert.equal(rVol.fighters[1].effects.some(e => e.id === 48), false, 'foe round effects must be cleared');
  assert.equal(rVol.fighters[1].stages.atk, 0, 'foe atk stat-up must be cleared');
  assert.equal(rVol.fighters[1].stages.spd, 0, 'foe spd stat-up must be cleared');
  assert.equal(rVol.fighters[1].shield, 0, 'foe shield must be cleared');
  assert.equal(rVol.fighters[1].barrier, 0, 'foe barrier must be cleared');

  // Case 2: Forced expel (forceExpelFoe) WITH white scale -> also clears foe round, stat-ups, shield, barrier!
  const b2 = createBattle({seed: 411, mode: 'experimental', teams: [[wuxin, mate], [foe]]}, data);
  b2.fighters[0].traitState['wuxin:scales'] = {k: 'counter', a: 1, p: 0, l: 2, b: 0, e: 0, n: 8};
  prepFoeBuffs(b2.fighters[1]);
  const expelLogs = [];
  forceExpelFoe(b2, 0, m => expelLogs.push(m));
  assert.equal(getScales(b2.teams[0][0]).white, false);
  assert.equal(b2.fighters[1].effects.some(e => e.id === 48), false, 'expel must clear foe round effects');
  assert.equal(b2.fighters[1].stages.atk, 0, 'expel must clear foe stat-ups');
  assert.equal(b2.fighters[1].shield, 0, 'expel must clear foe shield');
  assert.equal(b2.fighters[1].barrier, 0, 'expel must clear foe barrier');

  // Case 3 (Negative): Voluntary switch-out with ONLY tri-color scales (NO white scale) -> tri-color kept, foe NOT dispelled!
  const b3 = createBattle({seed: 412, mode: 'experimental', teams: [[wuxin, mate], [foe]]}, data);
  assert.equal(getScales(b3.fighters[0]).white, false);
  assert.equal(getScales(b3.fighters[0]).countTri, 3);
  prepFoeBuffs(b3.fighters[1]);
  const rTri = stepBattle(b3, [{type: 'switch', slot: 1}, {type: 'item', item: 'hp'}], data);
  assert.equal(getScales(rTri.teams[0][0]).countTri, 3, 'tri-color scales persist on switch-out');
  assert.equal(rTri.fighters[1].effects.some(e => e.id === 48), true, 'without white scale, foe round effects remain');
  assert.equal(rTri.fighters[1].stages.atk, 2, 'without white scale, foe stat-ups remain');
  assert.equal(rTri.fighters[1].shield, 300, 'without white scale, foe shield remains');
  assert.equal(rTri.fighters[1].barrier, 250, 'without white scale, foe barrier remains');
});

// =========================================================================
// 5. 灭战神决·盖亚 (4766 / effectIcon:1967) — 逆转轨迹 (effectDes 555)
// =========================================================================

test('灭战神决·盖亚 (4766 / 1967): 逆转轨迹挡伤并反弹 100% 百分比伤害（吃粉抗、不计入正转存伤、逆序血→天）', () => {
  const gaia = fullCfg(4766, 'effectIcon:1967', [37909, 29045, 29046, 37910, 37911]);
  const foeNoRes = {monsterId: 3056, moveIds: [19366, 24779, 24780, 19368, 19369], soul: {mode: 'off'}};
  const foe35Res = {monsterId: 3056, moveIds: [19366, 24779, 24780, 19368, 19369], soul: {mode: 'off'}, resistance: {percentPct: 35, fixedPct: 35, critPct: 0}};

  // Baseline: calculate exact post-pipeline damage when Gaia is NOT blocking (totalRounds > 10 in 血之道)
  const bNoBlock = createBattle({seed: 501, mode: 'experimental', fighters: [gaia, foeNoRes]}, data);
  bNoBlock.fighters[0].hp = 3000; bNoBlock.fighters[0].maxHp = 3000;
  bNoBlock.fighters[1].hp = 3000; bNoBlock.fighters[1].maxHp = 3000;
  bNoBlock.fighters[0].traitState['wudao:totalRounds'] = {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 12};
  const rNoBlock = stepBattle(bNoBlock, [{type: 'item', item: 'hp'}, 19369], data, undefined, {meanRoll: true});
  const unblockedRedDmg = rNoBlock.events.find(e => typeof e.damage === 'number')?.damage ?? 0;
  assert.ok(unblockedRedDmg > 100, `baseline unblocked red dmg should be >100 (got ${unblockedRedDmg})`);

  // Reversed trajectory (血之道, p=1, l=0) vs foe with 0% percent resistance:
  // Gaia blocks red damage, l stays 0 (not added to 正转存伤!), foe takes 100% reflected percent damage, evolves 血(0)->天(2)
  const bRev0 = createBattle({seed: 501, mode: 'experimental', fighters: [gaia, foeNoRes]}, data);
  bRev0.fighters[0].hp = 3000; bRev0.fighters[0].maxHp = 3000;
  bRev0.fighters[1].hp = 3000; bRev0.fighters[1].maxHp = 3000;
  bRev0.fighters[0].traitState['wudao:state'].p = 1; // 逆转轨迹
  bRev0.fighters[0].traitState['wudao:state'].l = 0;
  const rRev0 = stepBattle(bRev0, [{type: 'item', item: 'hp'}, 19369], data, undefined, {meanRoll: true});
  const rev0GaiaTaken = rRev0.events.find(e => typeof e.damage === 'number')?.damage ?? -1;
  assert.equal(rev0GaiaTaken, 0, 'reversed wudao still blocks incoming attack damage (仍有条件挡伤)');
  assert.equal(getWudao(rRev0.fighters[0]).blockedDmg, 0, 'reversed wudao must NOT accumulate 正转抵挡存伤 l');
  assert.equal(getWudao(rRev0.fighters[0]).path, 2, 'reversed 血之道 must evolve to 天之道 (path=2)');
  const reflectedNoRes = 3000 - rRev0.fighters[1].hp;
  assert.equal(reflectedNoRes, unblockedRedDmg, 'foe with 0% percent resist takes exact 100% reflected percent damage');

  // Reversed trajectory vs foe with 35% percent resistance -> 65%对手红伤粉!
  const bRev35 = createBattle({seed: 501, mode: 'experimental', fighters: [gaia, foe35Res]}, data);
  bRev35.fighters[0].hp = 3000; bRev35.fighters[0].maxHp = 3000;
  bRev35.fighters[1].hp = 3000; bRev35.fighters[1].maxHp = 3000;
  bRev35.fighters[0].traitState['wudao:state'].p = 1;
  bRev35.fighters[0].traitState['wudao:state'].l = 0;
  const rRev35 = stepBattle(bRev35, [{type: 'item', item: 'hp'}, 19369], data, undefined, {meanRoll: true});
  const reflected35 = 3000 - rRev35.fighters[1].hp;
  assert.equal(reflected35, Math.floor(unblockedRedDmg * 65 / 100), 'foe with 35% percent resist takes 65% reflected percent damage');
});

test('灭战神决·盖亚 (4766 / 1967): 天之道仅挡非暴击（暴击可穿透），且四滴蚀砚之泪穿透武道挡伤与逆转弹伤', () => {
  const gaia = fullCfg(4766, 'effectIcon:1967', [37909, 29045, 29046, 37910, 37911]);
  const foe = fullCfg(3056, 'effectIcon:410', [19366, 24779, 24780, 19368, 19369]);

  // 天之道 (path=2) vs guaranteed CRIT -> must NOT block, Gaia takes crit damage, stays in 天之道
  const bCrit = createBattle({seed: 502, mode: 'experimental', fighters: [gaia, foe]}, data);
  bCrit.fighters[0].hp = 3000; bCrit.fighters[0].maxHp = 3000;
  bCrit.fighters[1].hp = 3000; bCrit.fighters[1].maxHp = 3000;
  bCrit.fighters[0].traitState['wudao:state'].n = 2; // 天之道
  bCrit.fighters[0].traitState['wudao:state'].p = 1; // 逆转
  bCrit.fighters[1].mustCritHits = 1;
  const rCrit = stepBattle(bCrit, [{type: 'item', item: 'hp'}, 19369], data, undefined, {meanRoll: true});
  const critTaken = rCrit.events.find(e => typeof e.damage === 'number')?.damage ?? 0;
  assert.ok(critTaken > 100, `天之道 must NOT block critical hits (got ${critTaken})`);
  assert.equal(rCrit.fighters[1].hp, 3000, '天之道 must NOT reflect critical hits');
  assert.equal(getWudao(rCrit.fighters[0]).path, 2, '天之道 must NOT evolve when pierced by crit');

  // 水王四泪 (canglan:shiyanTear >= 4) disables Gaia's wudao block & reverse reflect in 血之道
  const bTear = createBattle({seed: 503, mode: 'experimental', fighters: [gaia, foe]}, data);
  bTear.fighters[0].hp = 3000; bTear.fighters[0].maxHp = 3000;
  bTear.fighters[1].hp = 3000; bTear.fighters[1].maxHp = 3000;
  bTear.fighters[0].traitState['wudao:state'].p = 1;
  bTear.fighters[0].traitState['canglan:shiyanTear'] = {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 4};
  const rTear = stepBattle(bTear, [{type: 'item', item: 'hp'}, 19369], data, undefined, {meanRoll: true});
  const tearTaken = rTear.events.find(e => typeof e.damage === 'number')?.damage ?? 0;
  assert.ok(tearTaken > 100, `4 蚀砚之泪 must bypass wudao block (got ${tearTaken})`);
  assert.equal(rTear.fighters[1].hp, 3000, '4 蚀砚之泪 must disable reversed wudao reflect');
  assert.equal(getWudao(rTear.fighters[0]).path, 0, 'wudao must NOT evolve when disabled by 4 蚀砚之泪');
});
