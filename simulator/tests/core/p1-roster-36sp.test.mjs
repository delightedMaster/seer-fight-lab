import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {execFileSync, spawn} from 'node:child_process';
import readline from 'node:readline';
import {loadData, defaultDataRoot} from '../../data.mjs';
import {buildCatalog} from '../../catalog.mjs';
import {defaultRegularMoveIds} from '../../default-moves.mjs';
import {createBattle, stepBattle, support, skillPools} from '../../engine.mjs';
import {soulOptions} from '../../souls/catalog.mjs';
import {
  loadReadyRoster,
  isLegalSelection,
  hasExclusiveConflict,
  sampleLegalTeamIndices,
} from '../../../rl/roster.mjs';

const data = loadData({dataRoot: defaultDataRoot()});
const catalog = buildCatalog(data);
const meta = JSON.parse(fs.readFileSync(new URL('../../meta-top20.json', import.meta.url), 'utf8'));
const moveById = new Map(data.moves.map(m => [m.ID, m]));

const EXPECTED_NEW_7 = [
  {
    id: 3637,
    name: '不灭地威·萨瑞卡',
    limit: null,
    soulId: 'effectIcon:928',
    isAdv: 0,
    regularIds: [32175, 26194, 26195, 32177],
    regularNames: ['尖角突袭', '憾地之力', '斗志激昂', '流沙封魂阵'],
    fifthId: 32178,
    fifthName: 'X·天罡碎岩',
    forbiddenNames: ['铁臂'],
  },
  {
    id: 3740,
    name: '怒涛·沧岚',
    limit: null,
    soulId: 'effectIcon:1932',
    isAdv: 1,
    regularIds: [37806, 28972, 37807, 26427],
    regularNames: ['洛渚凌波', '水月幽溟', '王·澥宇浮岚', '沧海永存'],
    fifthId: 37808,
    fifthName: '王·浩露倾天',
    forbiddenNames: ['灵光'],
  },
  {
    id: 4126,
    name: '乌拉诺斯',
    limit: null,
    soulId: 'effectIcon:1357',
    isAdv: 0,
    regularIds: [34594, 27347, 27348, 34598],
    regularNames: ['无妄天雷', '神主敕令', '恣睢暴君', '陨雷降世斩'],
    fifthId: 34599,
    fifthName: '穹·戾临寰宇',
    forbiddenNames: ['发电'],
  },
  {
    id: 4712,
    name: '龙琰',
    limit: '限3',
    soulId: 'effectIcon:1914',
    isAdv: 0,
    regularIds: [28933, 28934, 28935, 37741],
    regularNames: ['龙契·醒', '龙契·临', '龙契·惘', '龙契·葬'],
    fifthId: 28937,
    fifthName: '龙契·枷',
    forbiddenNames: ['力量'],
  },
  {
    id: 3741,
    name: '上古魔尊·库贝萨',
    limit: '限3',
    soulId: 'effectIcon:1016',
    isAdv: 0,
    regularIds: [32670, 29246, 22193, 26430],
    regularNames: ['横扫大荒', '荒予咒缚', '符文锁链', '上古魔尊'],
    fifthId: 32673,
    fifthName: '魔·暴虐无道',
    forbiddenNames: ['伏魔天威阵'],
  },
  {
    id: 4971,
    name: '黄月英',
    limit: null,
    soulId: 'effectIcon:2172',
    isAdv: 0,
    regularIds: [38662, 29528, 29529, 38663],
    regularNames: ['泄机', '万变藏机', '贤音和寡', '墨录涕零心'],
    fifthId: 38664,
    fifthName: '洞观玄机变',
    forbiddenNames: ['大巧若拙'],
  },
  {
    id: 13311,
    name: '圣光灵神SP',
    limit: null,
    soulId: 'effectIcon:2162',
    isAdv: 0,
    regularIds: [38624, 29502, 29503, 38625],
    regularNames: ['承影', '圣堂之护', '驱魇逐邪', '诛魔破维阵'],
    fifthId: 38626,
    fifthName: '神念净世斩',
    forbiddenNames: ['战意'],
  },
];

test('meta-top20.json covers all 45 monsters (Top 30 + Batch 7 + 13311 SP + Batch 8-9 Sparring) and audit-meta reports 45/45 READY', () => {
  assert.equal(meta.monsters.length, 45, 'expected 45 entries in simulator/meta-top20.json');
  const byId = new Map(meta.monsters.map(m => [m.id, m]));
  for (const spec of EXPECTED_NEW_7) {
    const entry = byId.get(spec.id);
    assert.ok(entry, `missing meta entry for ${spec.id} ${spec.name}`);
    assert.equal(entry.soulId, spec.soulId);
    assert.equal(entry.limit, spec.limit);
    assert.equal(entry.isAdv, spec.isAdv);
    assert.deepEqual(entry.coreMoveIds, [...spec.regularIds, spec.fifthId]);

    const soul = soulOptions(data, spec.id).find(s => s.id === spec.soulId);
    assert.ok(soul && ['complete', 'model'].includes(soul.support), `${spec.name} soul ${spec.soulId} not ready`);
    for (const mid of entry.coreMoveIds) {
      const mv = moveById.get(mid);
      assert.ok(mv, `missing move ${mid}`);
      assert.equal(support(mv, data).ok, true, `${spec.name} move ${mv.Name}(${mid}) failed support`);
    }
  }

  const auditOut = execFileSync(process.execPath, ['simulator/audit-meta.mjs'], {
    encoding: 'utf8',
    env: {...process.env, SEER_DATA_DIR: defaultDataRoot()},
  });
  assert.match(auditOut, /Summary: 45\/45 READY \| Souls: 45\/45 \| Core moves: 45\/45/);
});

test('defaultRegularMoveIds selects exact 2026 optimal 4 regular moves for all 7 new monsters (catalog & raw) and eliminates trash moves', () => {
  for (const spec of EXPECTED_NEW_7) {
    const catMon = catalog.monsters.find(m => m.ID === spec.id);
    const rawMon = data.monsters.find(m => m.ID === spec.id);
    assert.ok(catMon && rawMon, `missing monster ${spec.id}`);

    const catIds = defaultRegularMoveIds(catMon, catalog);
    const rawIds = defaultRegularMoveIds(rawMon, data);
    assert.deepEqual(catIds, spec.regularIds, `${spec.name} catalog defaultRegularMoveIds mismatch`);
    assert.deepEqual(rawIds, spec.regularIds, `${spec.name} raw defaultRegularMoveIds mismatch`);

    const names = catIds.map(id => moveById.get(id)?.Name);
    assert.deepEqual(names, spec.regularNames);
    for (const bad of spec.forbiddenNames) {
      assert.equal(names.includes(bad), false, `${spec.name} should never pick ${bad}`);
    }

    const pools = skillPools(rawMon);
    assert.ok(pools.fifth.includes(spec.fifthId), `${spec.name} fifth move ${spec.fifthId} not in fifth pool`);
    assert.equal(moveById.get(spec.fifthId)?.Name, spec.fifthName);
  }

  // All 37 meta monsters yield 4 supported regular moves in defaultRegularMoveIds
  for (const entry of meta.monsters) {
    const catMon = catalog.monsters.find(m => m.ID === entry.id);
    const ids = defaultRegularMoveIds(catMon, catalog);
    assert.equal(ids.length, 4, `${entry.name} should have 4 default regular moves`);
    for (const id of ids) {
      assert.equal(support(moveById.get(id), data).ok, true, `${entry.name} default move ${id} must pass support`);
    }
  }
});

test('rl/roster.mjs loads all 45 READY monsters, keeps Top-30 vocab indices stable, and enforces 3311/13311 mutual exclusion', () => {
  const {roster, monsterVocab, moveVocab, exclusiveGroups} = loadReadyRoster(data);
  assert.equal(roster.length, 45, 'expected 45 READY roster monsters');
  assert.equal(monsterVocab.size, 45);
  assert.ok(moveVocab.size >= 170, `expected expanded moveVocab, got ${moveVocab.size}`);
  assert.ok(
    exclusiveGroups.some(g => g.includes(3311) && g.includes(13311)),
    'exclusiveGroups must include [3311, 13311]',
  );

  // Top 30 preserve exact 1..30 monsterVocab indices for checkpoint compatibility; new 7 occupy 31..37
  for (let i = 0; i < 30; i++) {
    assert.equal(monsterVocab.get(meta.monsters[i].id), i + 1);
  }
  for (let i = 30; i < 37; i++) {
    assert.equal(monsterVocab.get(meta.monsters[i].id), i + 1);
  }

  // Check awakened config propagation for 3740 怒涛·沧岚 and exact 5 moves for all 7 new monsters
  const byId = new Map(roster.map(r => [r.id, r]));
  for (const spec of EXPECTED_NEW_7) {
    const r = byId.get(spec.id);
    assert.ok(r, `missing roster entry ${spec.id}`);
    assert.deepEqual(r.moveIds, [...spec.regularIds, spec.fifthId]);
    assert.equal(r.limit, spec.limit);
  }
  const canglan = byId.get(3740);
  assert.equal(canglan.config.isAdv, 1, '3740 怒涛·沧岚 config should carry isAdv: 1');
  assert.ok(canglan.stats.hp > 900, '3740 怒涛·沧岚 should use awakened HP race 182');

  // Mutual exclusion checks: 3311 & 13311 cannot coexist in sports OR wild mode
  const m3311 = byId.get(3311);
  const m13311 = byId.get(13311);
  const openOthers = roster.filter(r => !r.limit && r.id !== 3311 && r.id !== 13311);
  assert.equal(hasExclusiveConflict([m3311, m13311]), true);
  assert.equal(isLegalSelection([m3311, ...openOthers.slice(0, 5)], 'sports'), true);
  assert.equal(isLegalSelection([m13311, ...openOthers.slice(0, 5)], 'sports'), true);
  assert.equal(isLegalSelection([m3311, m13311, ...openOthers.slice(0, 4)], 'sports'), false, '3311+13311 illegal in sports');
  assert.equal(isLegalSelection([m3311, m13311, ...openOthers.slice(0, 4)], 'wild'), false, '3311+13311 illegal in wild too');
  // Synthetic IDs without exclusiveGroup metadata still rejected via EXCLUSIVE_GROUPS
  assert.equal(isLegalSelection([{id: 3311, limit: null}, {id: 13311, limit: null}], 'wild'), false);

  // Random legal team/bag sampling never pairs 3311 & 13311
  let seed = 20261209;
  const rand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (const mode of ['sports', 'wild']) {
    for (const k of [6, 12]) {
      for (let t = 0; t < 200; t++) {
        const idxs = sampleLegalTeamIndices(roster, k, {ruleMode: mode, rand, exclusiveGroups});
        const entries = idxs.map(i => roster[i]);
        assert.equal(entries.length, k);
        assert.equal(isLegalSelection(entries, mode, exclusiveGroups), true, `sampled ${k}-team illegal in ${mode}`);
        const idSet = new Set(entries.map(e => e.id));
        assert.equal(idSet.has(3311) && idSet.has(13311), false, '3311 and 13311 must never be co-sampled');
      }
    }
  }

  // Smoke battle using the 7 new monsters directly from roster configs
  const teamA = [3637, 3740, 4126, 4712, 3741, 4971].map(id => structuredClone(byId.get(id).config));
  const teamB = [13311, 4186, 4766, 4950, 4000, 3788].map(id => structuredClone(byId.get(id).config));
  let st = createBattle({seed: 77, mode: 'experimental', teams: [teamA, teamB]}, data);
  for (let step = 0; step < 3 && !st.result; step++) {
    const a0 = st.phase === 'switch' ? {type: 'switch', slot: st.teams[0].findIndex((f, i) => i !== st.active[0] && f.hp > 0)} : st.fighters[0].moves[0].id;
    const a1 = st.phase === 'switch' ? {type: 'switch', slot: st.teams[1].findIndex((f, i) => i !== st.active[1] && f.hp > 0)} : st.fighters[1].moves[0].id;
    st = stepBattle(st, [a0, a1], data, undefined, {silent: true});
  }
  assert.ok(st.round >= 1 && Number.isFinite(st.fighters[0].hp));
});

test('rl/bridge.mjs reports 45 READY monsters (monster_vocab_size=46) and runs 6v6 batches cleanly', async () => {
  const proc = spawn(process.execPath, ['rl/bridge.mjs', '--envs', '4', '--team-size', '6'], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: {...process.env, SEER_DATA_DIR: defaultDataRoot()},
  });
  const rl = readline.createInterface({input: proc.stdout});
  const send = (obj) => new Promise((resolve, reject) => {
    const onErr = (chunk) => reject(new Error(chunk.toString()));
    proc.stderr.once('data', onErr);
    rl.once('line', (line) => {
      proc.stderr.off('data', onErr);
      resolve(JSON.parse(line));
    });
    proc.stdin.write(JSON.stringify(obj) + '\n');
  });
  try {
    const info = await send({cmd: 'info'});
    assert.equal(info.ok, true);
    assert.equal(info.roster.length, 45);
    assert.equal(info.monster_vocab_size, 46);
    assert.ok(info.exclusive_groups.some(g => g.includes(3311) && g.includes(13311)));

    const idxById = new Map(info.roster.map(r => [r.id, r.idx]));
    const teamNew6 = [3637, 3740, 4126, 4712, 3741, 4971].map(id => idxById.get(id));
    const teamWithSp = [13311, 4186, 4766, 4950, 4000, 3788].map(id => idxById.get(id));
    const reset = await send({
      cmd: 'reset_batch',
      teams: [[teamNew6, teamWithSp], [teamWithSp, teamNew6], [teamNew6, teamWithSp], [teamWithSp, teamNew6]],
      seeds: [11, 22, 33, 44],
    });
    assert.equal(reset.ok, true);
    assert.ok(reset.obs0[0].fighter_ids.slice(0, 6).every(fid => fid >= 31 && fid <= 36));
    const step = await send({cmd: 'step_batch', bot0: 'greedy', bot1: 'greedy'});
    assert.equal(step.ok, true);
    assert.ok(step.rewards0.every(Number.isFinite));
  } finally {
    rl.close();
    proc.kill();
  }
});
