/**
 * Capture-to-Observation Translator (`rl/translate.mjs`).
 *
 * Converts `seer-fight-record` battle JSON (or live BattleTracker snapshots)
 * into simulator-compatible `(state, liveView)` and `encodeObservation` tensors
 * matching `rl/encoder.mjs` (both 24/90/34 live checkpoints and 34/112/34 models).
 */
import fs from 'node:fs';
import readline from 'node:readline';
import {loadData, defaultDataRoot} from '../simulator/data.mjs';
import {
  skillPools, isTeamBattle, createBattle, stepBattle, cloneBattleState,
  isPlayableMonsterId, getMoveById,
  markObservedInitialEffects, replayObservedSwitch, replayObservedTurn,
} from '../simulator/engine.mjs';
import {isMoveStoneMoveId} from '../simulator/equipment/index.mjs';
import {engineStatusFromClient} from '../simulator/statuses.mjs';
import {loadReadyRoster} from './roster.mjs';
import {getPublicNeutralStats, HISTORY_LEN} from './live-memory.mjs';
import {encodeObservation, actionIndexToEngine, numActionsForTeamSize, numFightersForTeamSize} from './encoder.mjs';
import {createSearchSession} from './online_search.mjs';

const SUIT_NAME_TO_ID = new Map([
  ['晨曦之星战甲', 'chenxi_zhixing'],
  ['晨曦之星', 'chenxi_zhixing'],
  ['影翼裁决', 'yingyi_caijue'],
  ['皇御神临战甲', 'huangyu_shenlin'],
]);
const SUIT_NUM_TO_ID = new Map([
  [447, 'chenxi_zhixing'],
  [462, 'yingyi_caijue'],
  [429, 'huangyu_shenlin'],
]);

const DEFAULT_FALLBACK_STATS = {atk: 380, def: 320, spAtk: 380, spDef: 320, spd: 340};

function toSuitId(playerInfo) {
  const s = playerInfo?.suit;
  if (!s) return null;
  if (s.id != null && SUIT_NUM_TO_ID.has(Number(s.id))) return SUIT_NUM_TO_ID.get(Number(s.id));
  if (s.name && SUIT_NAME_TO_ID.has(s.name)) return SUIT_NAME_TO_ID.get(s.name);
  return null;
}

function buildVocabMap(raw) {
  if (!raw) return null;
  if (raw instanceof Map) return raw;
  const m = new Map();
  for (const [k, v] of Object.entries(raw)) {
    const numK = Number(k);
    m.set(Number.isFinite(numK) && String(numK) === String(k) ? numK : k, Number(v));
  }
  return m;
}

function translateResistance(resObj) {
  if (!resObj || !resObj.enabled) return null;
  const resistAll = Number(resObj.resist_all ?? 0);
  const byStatusId = {};
  const ctlEntries = [];
  for (const slot of resObj.ctl || []) {
    if (!slot || slot.idx == null) continue;
    // Note: client status idx=0 is 麻痹 (valid control status when resistance is enabled!).
    const engId = engineStatusFromClient(Number(slot.idx));
    const pct = Number(slot.pct ?? 0);
    if (engId != null) {
      byStatusId[engId] = pct;
      ctlEntries.push({engId, pct});
    }
  }
  for (const slot of resObj.weak || []) {
    if (!slot || slot.idx == null || !Number(slot.idx)) continue;
    const engId = engineStatusFromClient(Number(slot.idx));
    if (engId != null) {
      byStatusId[engId] = Number(slot.pct ?? 0);
    }
  }
  ctlEntries.sort((a, b) => b.pct - a.pct);
  const pri = ctlEntries[0] ?? null;
  const sec = ctlEntries.find(e => e.engId !== pri?.engId) ?? null;
  return {
    byStatusId,
    fixedPct: Number(resObj.regular?.pct ?? 0),
    percentPct: Number(resObj.percent?.pct ?? 0),
    critPct: Number(resObj.crit?.pct ?? 0),
    primary: pri ? pri.engId : null,
    primaryPct: pri ? pri.pct : 0,
    secondary: sec ? sec.engId : null,
    secondaryPct: sec ? sec.pct : 0,
    otherPct: resistAll,
  };
}

function clampInt(v, lo, hi) {
  const n = Number(v);
  if (!Number.isFinite(n)) return lo;
  return Math.max(lo, Math.min(hi, Math.trunc(n)));
}

function popcount32(x) {
  let n = Number(x) >>> 0;
  let c = 0;
  while (n) {
    n &= n - 1;
    c++;
  }
  return c;
}

function makeCounter(n, extra = null) {
  const base = {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n};
  return extra ? {...base, ...extra} : base;
}

// Effect spec.op values that always correspond to authoritative server signs
// (134 亮节, 135 威怯, 136 武诛, 207 讨, 214 八方真武帝, 217 没夜之月).
const AUTH_SIGN_EFFECT_OPS = new Set([
  'liangjie',
  'weiqie',
  'wuzhu',
  'dihuangTao',
  'bafangZhenwudi',
  'moonNight',
]);

// Non-persistent per-fighter traitState keys that clear on switch-out.
const SWITCH_CLEARED_SERVER_TRAIT_KEYS = [
  'xinghuangProtectActive',
  'xinghuangProtectTurns',
  'moruier:blessing',
  'leiyi:awaken',
  'iceCurseTurns',
  'aiou:duel',
  'aiou:duelDefeat',
  'yingzhengJunlinTurns',
  'sate:dust',
  'glThunder',
  'weiyue:yongjun',
  'weiyue:jueyuan',
  'lusiwang:starSea',
  'mhwt:bao',
  'mhwtLyrics',
  'mhwtReducePct',
  'counter:sushuang',
];

// Active-fighter transient traitState keys that are always emitted in `snap.signs` when active,
// so absence from an authoritative `snap.signs` array means they expired / are 0.
const ABSENCE_CLEARED_TRAIT_KEYS = [
  'counter:jisha',
  'counter:sushuang',
  'xinghuangProtectActive',
  'xinghuangProtectTurns',
  'moruier:blessing',
  'leiyi:awaken',
  'iceCurseTurns',
  'xy:marks',
  'aiou:duel',
  'aiou:duelDefeat',
  'sate:dust',
  'yingzhengJunlinTurns',
  'glRongguang',
  'glThunder',
  'weiyue:yongjun',
  'weiyue:jueyuan',
  'lusiwang:starSea',
  'mhwt:bao',
  'mhwtLyrics',
  'mhwtReducePct',
  'leoZhoubian',
  'leoSundial',
  'counter:liuhunGu',
  'counter:ningjie',
  'counter:qionghua',
  'counter:chiyong',
  'counter:huanggu',
  'counter:starDial',
  'counter:chenlv',
];

const SHENHUN_BIT_ITEMS = [
  [1, 'status'],
  [2, 'statDown'],
  [4, 'percent'],
  [8, 'fixed'],
];

const WUXING_SIGN_NAMES = {
  196: '金之肃革',
  197: '木之伸曲',
  198: '水之掩藏',
  199: '火土之烈岩',
};

function translateStatusesAndEffects(statusList, signsList, maxHp, fighterMonsterId = 0) {
  const statuses = [];
  const effects = [];
  const traitState = {};
  const sideStatePatch = {};
  const hasAuthSigns = Array.isArray(signsList);

  for (const s of statusList || []) {
    const cid = Number(s.id);
    const turns = Number(s.turns ?? 1);
    // Client index 21 (异常免疫) & 17/18 (免疫) map to engine status immunity effect 48
    if (cid === 21 || cid === 17 || cid === 18) {
      effects.push({id: 48, kind: 'round', turns, immuneStatus: true, _serverAuth: true});
      continue;
    }
    const engId = engineStatusFromClient(cid);
    if (engId != null) {
      statuses.push({id: engId, turns});
    }
  }

  // Accumulators for multi-sign composite simulator records
  let hasWuxinScaleSign = false;
  let wuxinBits = 0;
  let wuxinWhiteTurns = 0;
  let hasXyMarks = false;
  let xyShenggao = 0;
  let xyXiehui = 0;
  let hasSuojieMh = false;
  let suojieMq = 0;
  let suojieHl = 0;
  let wuxingPatch = null;
  let oscarPatch = null;

  for (const sg of signsList || []) {
    const sid = Number(sg.id ?? 0);
    const lv = Number(sg.lv ?? 0);
    const rounds = Number(sg.rounds ?? 0);
    const sp = Number(sg.sp_value ?? 0);
    const dur = lv > 0 ? lv : (rounds > 0 ? rounds : 1);

    switch (sid) {
      // ---- 异常免疫 (次数类: 60 艾夏拉/通用, 100/179 次数异常免疫) ----
      case 60:
      case 100:
      case 179: {
        effects.push({
          id: 1440,
          signId: sid,
          kind: 'turn',
          turns: null,
          hits: null,
          shield: null,
          bind: 'self',
          countBased: true,
          immuneStatus: true,
          _serverAuth: true,
          spec: {op: 'immuneStatusCharges', left: dur},
        });
        continue;
      }

      // ---- 24 龙胆 (4421 赵云) ----
      case 24:
        traitState['zy:ld'] = makeCounter(clampInt(lv, 0, 7));
        continue;

      // ---- 30 永昌玺 / 31 君临天下 (4468 嬴政) ----
      case 30:
        traitState.yingzhengSeals = clampInt(lv, 0, 6);
        continue;
      case 31:
        traitState.yingzhengJunlinTurns = Math.max(0, dur);
        continue;

      // ---- 33 辛之印记 (3788 混元天尊) ----
      case 33:
        if (sp > 0) {
          // Synthetic / legacy fixture encoding Xin's remaining HP in sp_value
          traitState['xin:hp'] = {k: 'counter', a: 1, p: Math.max(1, maxHp), l: 0, b: 0, e: 0, n: sp};
        }
        if (lv > 0) {
          // Live server emits remaining turns (1..3) of 辛之印记 on active teammates after 3788 KO
          sideStatePatch.xinMarkTurns = lv;
        }
        continue;

      // ---- 45 拥君之盾 / 46 绝缘之罩 (4510 卫岳) ----
      case 45:
        traitState['weiyue:yongjun'] = {k: 'state', a: 1, p: 0, l: 1, b: 0, e: 0};
        continue;
      case 46:
        traitState['weiyue:jueyuan'] = {k: 'state', a: 1, p: 0, l: 1, b: 0, e: 0};
        continue;

      // ---- 48/49/50/51 红/黄/蓝/白龙鳞 (4500 武心婵) ----
      case 48:
        hasWuxinScaleSign = true;
        wuxinBits |= 1;
        continue;
      case 49:
        hasWuxinScaleSign = true;
        wuxinBits |= 2;
        continue;
      case 50:
        hasWuxinScaleSign = true;
        wuxinBits |= 4;
        continue;
      case 51:
        hasWuxinScaleSign = true;
        wuxinBits |= 8;
        wuxinWhiteTurns = dur;
        continue;

      // ---- 62 星皇之佑 (3291 瀚宇星皇) ----
      case 62:
        traitState.xinghuangProtectActive = true;
        traitState.xinghuangProtectTurns = dur;
        continue;

      // ---- 68 圣谕形态 / 69 邪魇形态 / 70 圣告 / 71 邪诲 (4554 圣谕邪魇) ----
      case 68:
        traitState['xy:form'] = {k: 'state', a: 1, v: 'shengyu'};
        continue;
      case 69:
        traitState['xy:form'] = {k: 'state', a: 1, v: 'xieyan'};
        continue;
      case 70:
        hasXyMarks = true;
        xyShenggao = clampInt(lv, 0, 3);
        continue;
      case 71:
        hasXyMarks = true;
        xyXiehui = clampInt(lv, 0, 3);
        continue;

      // ---- 75 空妄诗章 (4586 空元行者) ----
      case 75:
        traitState.kongyuanPoems = clampInt(lv, 0, 12);
        continue;

      // ---- 77 命起 / 78 魂落 (4599 混沌魔君索伦森) ----
      case 77:
        hasSuojieMh = true;
        suojieMq = clampInt(lv, 0, 3);
        continue;
      case 78:
        hasSuojieMh = true;
        suojieHl = clampInt(lv, 0, 3);
        continue;

      // ---- 83 灵茉之芯 / 84 芳馨祝福 (3613 芳馨·茉蕊儿) ----
      case 83:
        traitState['moruier:cores'] = makeCounter(clampInt(lv, 0, 3));
        continue;
      case 84:
        traitState['moruier:blessing'] = {k: 'turns', a: 1, p: 0, l: dur, b: 0, e: 0};
        continue;

      // ---- 86 战意 / 87 命运庇护 (4622 希拓) ----
      case 86:
        traitState.xituoWill = clampInt(lv, 0, 20);
        continue;
      case 87:
        if (lv > 0 || rounds > 0) {
          traitState.xituoDestinyShelter = true;
          traitState['xituo:destinyShelter'] = {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0};
        }
        continue;

      // ---- 97 星海之浸 (4648 星光·鲁斯王) ----
      case 97:
        traitState['lusiwang:starSea'] = {k: 'turns', a: 1, p: 0, l: Math.max(1, dur), b: 0, e: 0};
        continue;

      // ---- 101 蚩庸之锁 (4676 米斯蒂克) ----
      case 101:
        traitState['counter:chiyong'] = makeCounter(Math.max(0, lv));
        continue;

      // ---- 102 星盘 (4677 星辰万象·天启星魂) ----
      case 102:
        traitState['counter:starDial'] = makeCounter(clampInt(lv, 0, 12));
        continue;

      // ---- 114 神羽 (4732 闪光皮神) ----
      case 114:
        sideStatePatch.pishenFeathers = Math.max(0, lv);
        continue;

      // ---- 118 雷辰 / 119 觉醒 / 205 辰律 (4946 万霆神律·雷伊) ----
      case 118: {
        // Real server encodes 雷辰 sp_value as a 4-digit decimal string (e.g. 3021 = 3 lit, 3421 = 4 lit "ㄣ").
        const nonZeroDigits = sp > 0 ? String(Math.floor(sp)).split('').filter(ch => ch !== '0').length : 0;
        const lit = sp > 0 ? nonZeroDigits : Math.max(0, lv);
        const shaped = lit >= 4 && sp === 3421 ? 1 : 0;
        traitState['counter:leichen'] = makeCounter(clampInt(lit, 0, 4), {s: shaped});
        continue;
      }
      case 119:
        if (lv > 0 || rounds > 0) {
          traitState['leiyi:awaken'] = {k: 'turns', a: 1, p: 0, l: dur, b: 0, e: 0};
        }
        continue;
      case 205:
        traitState['counter:chenlv'] = makeCounter(clampInt(lv, 0, 4));
        continue;
      // ---- 227 神途之熠 (3311 圣光灵神): lv = 100*isDivine + 10*totalUnlocked + curLayers ----
      case 227:
        if (lv >= 0) {
          traitState['counter:shentu'] = makeCounter(clampInt(lv % 10, 0, 7));
        }
        continue;

      // ---- 110 寂杀之魄 / 111 肃霜之禁 (3886 冰魄·柯尔德) ----
      case 110:
        traitState['counter:jisha'] = makeCounter(clampInt(lv, 0, 3));
        continue;
      case 111:
        traitState['counter:sushuang'] = makeCounter(clampInt(lv, 0, 300));
        continue;

      // ---- 120 武道 (4766 灭战神决·盖亚) ----
      // Server bitmask: bit7 (128) = reversed, bits0..2 (1=血0 / 2=邪1 / 4=天2)
      case 120: {
        const reversed = (lv & 128) !== 0;
        const bits = lv & 127;
        const path = (bits & 4) ? 2 : (bits & 2) ? 1 : (bits & 1) ? 0 : clampInt(bits, 0, 2);
        traitState['wudao:state'] = {k: 'counter', a: 1, p: reversed ? 1 : 0, l: 0, b: 0, e: 0, n: path};
        continue;
      }

      // ---- 121 魔王咒怨 (4762 湮灭之主·咤克斯) ----
      case 121:
        traitState['counter:devilCurse'] = makeCounter(Math.max(0, lv));
        continue;

      // ---- 125 封邪之嶂 / 126 留魂之蛊 (3516 混沌地王莱茵哈特) ----
      case 125:
        traitState['counter:fengxie'] = makeCounter(clampInt(lv, 0, 4));
        continue;
      case 126:
        traitState['counter:liuhunGu'] = makeCounter(clampInt(lv, 0, 4));
        continue;

      // ---- 127 算力 (4797 蒂朵/计算) ----
      case 127:
        traitState['ds:compute'] = makeCounter(Math.max(0, lv));
        continue;

      // ---- 130 逆命之威 / 131 荒古之慑 (3524) ----
      case 130:
        traitState['counter:niming'] = makeCounter(clampInt(lv, 0, 5));
        continue;
      case 131:
        traitState['counter:huanggu'] = makeCounter(clampInt(lv, 0, 5));
        continue;

      // ---- 133 英雄之耀 / 134 亮节 / 135 威怯 / 136 武诛 (4800 无极圣武) ----
      case 133:
        traitState['counter:heroGlory'] = makeCounter(clampInt(lv, 0, 5));
        continue;
      case 134:
        effects.push({
          id: 2009, signId: 134, kind: 'turn', turns: dur, hits: null, shield: null,
          bind: 'target', origin: 'soul', _serverAuth: true, spec: {op: 'liangjie'},
        });
        continue;
      case 135:
        effects.push({
          id: 2009, signId: 135, kind: 'turn', turns: dur, hits: null, shield: null,
          bind: 'target', origin: 'soul', _serverAuth: true, spec: {op: 'weiqie'},
        });
        continue;
      case 136:
        effects.push({
          id: 2009, signId: 136, kind: 'turn', turns: dur, hits: null, shield: null,
          bind: 'target', origin: 'soul', _serverAuth: true, spec: {op: 'wuzhu'},
        });
        continue;

      // ---- 139 金祖之龍 / 140 玄源之㡣 (4186 镇世·乔特鲁德，全队在场精灵可见) ----
      case 139: {
        const rec = {k: 'mark', a: lv === 1 ? 1 : 0, p: 0, l: 0, b: 0, e: 0, v: lv === 2 ? 1 : 0};
        sideStatePatch.jinzuAlive = lv === 1;
        sideStatePatch.jinzuVanished = lv === 2;
        sideStatePatch._qiaoJinzu = rec;
        if (fighterMonsterId === 4186) traitState['qiao:jinzu'] = rec;
        continue;
      }
      case 140: {
        const rec = {k: 'mark', a: lv === 1 ? 1 : 0, p: 0, l: 0, b: 0, e: 0, v: lv === 2 ? 1 : 0};
        sideStatePatch.xuanyuanAlive = lv === 1;
        sideStatePatch.xuanyuanVanished = lv === 2;
        sideStatePatch._qiaoXuanyuan = rec;
        if (fighterMonsterId === 4186) traitState['qiao:xuanyuan'] = rec;
        continue;
      }

      // ---- 141 曝 / 142 唱词 (4853 梅赫维特) ----
      case 141:
        traitState['mhwt:bao'] = {k: 'state', a: 1, p: 0, l: 1, b: 0, e: 0};
        continue;
      case 142: {
        const lyrics = sp > 0
          ? String(Math.trunc(sp)).split('').map(Number).filter(d => d >= 1 && d <= 4)
          : [];
        if (lyrics.length > 0) {
          traitState.mhwtLyrics = lyrics;
          traitState.mhwtReducePct = lyrics.length * 15;
        }
        continue;
      }

      // ---- 143 苍茫树海 (3739 玛洛迪斯) ----
      case 143:
        traitState.maluo2190TempMaxHp = Math.max(0, sp > 0 ? sp : lv);
        continue;

      // ---- 147 旧日之晷 / 148 宙变之殢 (4125 莱奥) ----
      case 147:
        traitState.leoSundial = clampInt(lv, 0, 5);
        continue;
      case 148:
        traitState.leoZhoubian = clampInt(lv, 0, 5);
        continue;

      // ---- 155 宁界之律 / 156 琼华之庇 (3711 圣光莫妮卡) ----
      case 155:
        traitState['counter:ningjie'] = makeCounter(clampInt(lv, 0, 5));
        continue;
      case 156:
        traitState['counter:qionghua'] = makeCounter(clampInt(lv, 0, 4));
        continue;

      // ---- 160 黯穹之尘 (4354 狂沙之主·萨特) ----
      case 160:
        if (lv > 0) traitState['sate:dust'] = {k: 'times', a: 1};
        continue;

      // ---- 175 百炼之炎 (3407 格劳恩斯觉醒) ----
      case 175:
        traitState.glBailian = clampInt(lv, 0, 3);
        continue;

      // ---- 182 骑士决斗 / 183 骑士决斗·落败 (4911 星光·艾欧丽娅) ----
      case 182:
        if (lv > 0) traitState['aiou:duel'] = {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0};
        continue;
      case 183:
        if (lv > 0) traitState['aiou:duelDefeat'] = {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0};
        continue;

      // ---- 189 咽咎尸骸 (3847 魂帝·天循道) ----
      case 189:
        traitState['counter:yanjiu'] = makeCounter(Math.max(0, lv), {l: 1});
        continue;

      // ---- 194 神圣之霆 / 195 荣光之裁 (4004 圣光格劳瑞) ----
      case 194:
        traitState.glThunder = Math.max(0, lv);
        continue;
      case 195:
        traitState.glRongguang = clampInt(lv, 0, 3);
        continue;

      // ---- 196~199 五行印记 (4930 帝皇铠甲) ----
      case 196:
      case 197:
      case 198:
      case 199: {
        wuxingPatch ??= {};
        wuxingPatch[WUXING_SIGN_NAMES[sid]] = dur;
        continue;
      }

      // ---- 201 冰呪 (4942 极度冰凌·阿克希亚) ----
      case 201:
        traitState.iceCurseTurns = dur;
        continue;

      // ---- 207 讨 (4950 帝皇之戎) ----
      case 207:
        effects.push({
          id: 2149, signId: 207, kind: 'turn', turns: null, hits: null, shield: null,
          bind: 'target', origin: 'soul', _serverAuth: true, spec: {op: 'dihuangTao'},
        });
        continue;

      // ---- 209/210/211 熔/霜/灿之加护 (奥斯卡) ----
      case 209:
        oscarPatch ??= {};
        oscarPatch.rong = true;
        continue;
      case 210:
        oscarPatch ??= {};
        oscarPatch.shuang = true;
        continue;
      case 211:
        oscarPatch ??= {};
        oscarPatch.can = true;
        continue;

      // ---- 214 八方真武帝 / 218 气吞山河 (4995 镇世神岳·玄武) ----
      case 214:
        effects.push({
          id: 2144, signId: 214, kind: 'turn', turns: dur, hits: null, shield: null,
          bind: 'self', origin: 'soul', _serverAuth: true, spec: {op: 'bafangZhenwudi'},
        });
        continue;
      case 218: {
        const layers = clampInt(lv, 0, 5);
        traitState['counter:qitun'] = makeCounter(layers, {l: 1});
        if (layers >= 5) {
          traitState['xuanwu:bafangPerm'] = {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0};
        }
        continue;
      }

      // ---- 216 弥沦之镜 (3432) ----
      case 216:
        traitState['counter:mirror'] = makeCounter(clampInt(lv, 0, 4));
        continue;

      // ---- 217 没夜之月 (柯尔霍德) ----
      case 217:
        effects.push({
          id: 2579, signId: 217, kind: 'turn', turns: dur, hits: null, shield: null,
          bind: 'target', _serverAuth: true, spec: {op: 'moonNight', celestialKind: 'moon'},
        });
        continue;

      // ---- 226 神魂之器 (bitmask 1/2/4/8) ----
      case 226: {
        const items = [];
        const removed = [];
        for (const [bit, label] of SHENHUN_BIT_ITEMS) {
          if ((lv & bit) !== 0) items.push(label);
          else removed.push(label);
        }
        sideStatePatch.shenhun = {items, removed};
        continue;
      }

      // ---- 229 天机 (4971 月影) ----
      case 229:
        traitState['yueying:dongtianji'] = makeCounter(Math.max(0, lv));
        continue;

      default:
        break;
    }

    if (rounds > 0) {
      // Keep client sign ID separate from engine SideEffect IDs (avoids collision with e.g. 48/191/821).
      effects.push({id: null, signId: sid, kind: 'round', turns: rounds, _serverAuth: true});
    }
  }

  if (hasWuxinScaleSign) {
    traitState['wuxin:scales'] = {k: 'counter', a: 1, p: 0, l: wuxinWhiteTurns, b: 0, e: 0, n: wuxinBits};
  }
  if (hasXyMarks) {
    traitState['xy:marks'] = {shenggao: xyShenggao, xiehui: xyXiehui, pendingDec: 0};
  }
  if (hasSuojieMh) {
    traitState['suojie:mh'] = {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, mq: suojieMq, hl: suojieHl};
  }
  if (wuxingPatch) {
    sideStatePatch.wuxing = wuxingPatch;
  }
  if (oscarPatch) {
    sideStatePatch.oscarBlessings = oscarPatch;
  }

  return {statuses, effects, traitState, sideStatePatch, hasAuthSigns};
}

function validSkills(skills) {
  if (!Array.isArray(skills)) return [];
  return skills.filter(sk => sk && Number(sk.id ?? 0) > 0);
}

function tagMovesWithFifth(skills, monster) {
  const clean = validSkills(skills);
  if (clean.length === 0) return [];
  const fifthSet = monster ? new Set(skillPools(monster).fifth) : new Set();
  const out = [];
  let hasExplicitFifth = false;
  for (const sk of clean) {
    const id = Number(sk.id ?? 0);
    if (!id) continue;
    const isFifth = fifthSet.has(id);
    if (isFifth) hasExplicitFifth = true;
    out.push({id, pp: Math.max(0, Number(sk.pp ?? 5)), fifth: isFifth});
  }
  // If monster metadata wasn't matched and there are 5 moves, mark slot 4 as fifth move fallback.
  if (!hasExplicitFifth && out.length === 5) {
    out[4].fifth = true;
  }
  return out;
}

function applyServerLockedSkills(fighter, lockedSkills) {
  if (!fighter || !Array.isArray(fighter.moves) || !Array.isArray(lockedSkills) || !lockedSkills.length) return;
  for (let i = 0; i < fighter.moves.length && i < lockedSkills.length; i++) {
    const mv = fighter.moves[i];
    if (!mv) continue;
    const v = Number(lockedSkills[i] ?? 0);
    // Seer protocol: 0 < v < 1000 => sealed/locked (e.g. 2=嬴政封第五, 3=武心婵封第五, 5=咤克斯废除第五);
    // v === 1001 => free PP (exempt from PP check, e.g. 宁界之律 / 英雄之耀 / 玄源之龙).
    if (v > 0 && v < 1000) {
      mv.locked = true;
      mv.freePp = false;
    } else if (v === 1001) {
      mv.freePp = true;
      if (mv.maxPp !== 0) mv.locked = false;
    } else if (v === 0) {
      mv.freePp = false;
      if (mv.maxPp !== 0 && !(mv.fifth && fighter.traitState?.['zax:fifthLocked']?.a === 1)) {
        mv.locked = false;
      }
    }
  }
}

function syncMovesFromServer(fighter, serverSkills, monsterById, {revealAllMoves = true, lockedSkills = null} = {}) {
  const clean = validSkills(serverSkills);
  if (!fighter || !clean.length) return;
  const mon = monsterById.get(fighter.monsterId) ?? null;
  if (revealAllMoves) {
    const prevById = new Map((fighter.moves || []).map(m => [Number(m.id), m]));
    const nextMoves = tagMovesWithFifth(clean, mon);
    for (const mv of nextMoves) {
      const prev = prevById.get(Number(mv.id));
      if (prev) {
        if (prev.maxPp === 0) mv.maxPp = 0;
        if (prev.locked) mv.locked = true;
        if (prev.freePp) mv.freePp = true;
      }
    }
    fighter.moves = nextMoves;
    if (lockedSkills) applyServerLockedSkills(fighter, lockedSkills);
    return;
  }
  // Strict FOW: never leak unrevealed enemy moves; only update PP for moves already revealed.
  if (!fighter.moves?.length) return;
  const ppById = new Map(clean.map(sk => [Number(sk.id), Math.max(0, Number(sk.pp ?? 0))]));
  for (const mv of fighter.moves) {
    if (ppById.has(mv.id)) {
      mv.pp = ppById.get(mv.id);
    }
  }
}

function makeFighter(pet, suitId, {data, monsterById, revealed = true, forceFullHp = false} = {}) {
  const mon = monsterById.get(Number(pet.pet_id ?? 0)) ?? null;
  const pubStats = mon ? getPublicNeutralStats(mon) : DEFAULT_FALLBACK_STATS;
  const rawStats = pet.stats && (pet.stats.atk || pet.stats.spd)
    ? {
        atk: Number(pet.stats.atk ?? pubStats.atk),
        def: Number(pet.stats.def ?? pubStats.def),
        spAtk: Number(pet.stats.sp_atk ?? pet.stats.spAtk ?? pubStats.spAtk),
        spDef: Number(pet.stats.sp_def ?? pet.stats.spDef ?? pubStats.spDef),
        spd: Number(pet.stats.spd ?? pubStats.spd),
      }
    : {...pubStats};

  const maxHp = Math.max(1, Number(pet.max_hp || mon?.HP || 1000));
  const hp = forceFullHp ? maxHp : Math.max(0, Number(pet.hp ?? maxHp));
  // When initializing from players.*.pets (forceFullHp=true), pet.btl_elemtype is end-of-match;
  // always start from base species type so form-changers (e.g. 3311 圣光灵神 65->223) don't start transformed.
  const petType = Number((forceFullHp ? 0 : pet.btl_elemtype) || pet.base?.type || mon?.Type || 1);

  return {
    monsterId: Number(pet.pet_id ?? 0),
    name: pet.name || mon?.DefName || `PET_${pet.pet_id}`,
    catchTime: Number(pet.catch_time ?? 0),
    type: petType,
    level: Number(pet.level || 100),
    hp,
    maxHp,
    initMaxHp: maxHp,
    shield: Number(pet.special?.shield ?? pet.special?.shield_round_end ?? 0),
    barrier: Number(pet.special?.barrier ?? pet.special?.barrier_round_end ?? 0),
    stats: rawStats,
    stages: {atk: 0, def: 0, spAtk: 0, spDef: 0, spd: 0, acc: 0},
    statuses: [],
    effects: [],
    traitState: {},
    moves: revealed ? tagMovesWithFifth(validSkills(pet.initial_skills).length ? pet.initial_skills : (pet.skills || []), mon) : [],
    equipment: {suit: suitId ? {id: suitId} : null},
    resistance: revealed ? translateResistance(pet.resistance) : null,
    turnsOnField: 0,
    lastAttackTaken: 0,
  };
}

function applySideSignPatch(state, side, sideStatePatch, hasAuthSigns) {
  if (!state || side == null || side < 0 || side > 1) return;
  if (!Array.isArray(state.sideState)) state.sideState = [{}, {}];
  if (!Array.isArray(state._serverSideState)) state._serverSideState = [{}, {}];
  if (!Array.isArray(state._serverClearedSideKeys)) state._serverClearedSideKeys = [new Set(), new Set()];
  const ss = state.sideState[side] || (state.sideState[side] = {});
  const authSs = state._serverSideState[side];
  const clearedSs = state._serverClearedSideKeys[side];

  // Propagate 139/140 (金祖之龍 / 玄源之㡣) onto the team's 4186 fighter even while 4186 is on bench
  const team = state.teams?.[side] || [];
  const qiao = team.find(m => m && m.monsterId === 4186) || null;
  if (sideStatePatch._qiaoJinzu && qiao) {
    qiao.traitState ??= {};
    qiao._serverTs ??= {};
    qiao.traitState['qiao:jinzu'] = structuredClone(sideStatePatch._qiaoJinzu);
    qiao._serverTs['qiao:jinzu'] = structuredClone(sideStatePatch._qiaoJinzu);
    qiao._serverClearedTraitKeys?.delete('qiao:jinzu');
  }
  if (sideStatePatch._qiaoXuanyuan && qiao) {
    qiao.traitState ??= {};
    qiao._serverTs ??= {};
    qiao.traitState['qiao:xuanyuan'] = structuredClone(sideStatePatch._qiaoXuanyuan);
    qiao._serverTs['qiao:xuanyuan'] = structuredClone(sideStatePatch._qiaoXuanyuan);
    qiao._serverClearedTraitKeys?.delete('qiao:xuanyuan');
  }

  for (const [k, v] of Object.entries(sideStatePatch)) {
    if (k.startsWith('_')) continue;
    clearedSs.delete(k);
    if (k === 'wuxing') {
      ss.wuxing = structuredClone(v);
      authSs.wuxing = structuredClone(v);
    } else if (k === 'oscarBlessings') {
      ss.oscarBlessings = {...(ss.oscarBlessings || {}), ...v};
      authSs.oscarBlessings = {...(authSs.oscarBlessings || {}), ...v};
    } else {
      ss[k] = structuredClone(v);
      authSs[k] = structuredClone(v);
    }
  }

  // When an authoritative signs array is present, clear expired transient side-level signs
  if (hasAuthSigns) {
    if (sideStatePatch.xinMarkTurns == null) {
      delete ss.xinMarkTurns;
      delete authSs.xinMarkTurns;
      clearedSs.add('xinMarkTurns');
    }
    if (!sideStatePatch.wuxing) {
      delete ss.wuxing;
      delete authSs.wuxing;
      clearedSs.add('wuxing');
    }
    if (sideStatePatch.pishenFeathers == null && authSs.pishenFeathers != null) {
      ss.pishenFeathers = 0;
      authSs.pishenFeathers = 0;
    }
    if (sideStatePatch._qiaoJinzu == null && authSs.jinzuAlive === true) {
      ss.jinzuAlive = false;
      authSs.jinzuAlive = false;
      if (qiao) {
        const deadRec = {k: 'mark', a: 0, p: 0, l: 0, b: 0, e: 0, v: 0};
        qiao.traitState ??= {};
        qiao._serverTs ??= {};
        qiao.traitState['qiao:jinzu'] = deadRec;
        qiao._serverTs['qiao:jinzu'] = structuredClone(deadRec);
      }
    }
    if (sideStatePatch._qiaoXuanyuan == null && authSs.xuanyuanAlive === true) {
      ss.xuanyuanAlive = false;
      authSs.xuanyuanAlive = false;
      if (qiao) {
        const deadRec = {k: 'mark', a: 0, p: 0, l: 0, b: 0, e: 0, v: 0};
        qiao.traitState ??= {};
        qiao._serverTs ??= {};
        qiao.traitState['qiao:xuanyuan'] = deadRec;
        qiao._serverTs['qiao:xuanyuan'] = structuredClone(deadRec);
      }
    }
  }
}

function applyPetSnapshot(fighter, snap, petMeta, monsterById, {revealAllMoves = true, state = null, side = null} = {}) {
  if (!fighter) return;
  if (snap) {
    if (snap.max_hp) fighter.maxHp = Math.max(1, Number(snap.max_hp));
    if (snap.hp != null) fighter.hp = Math.max(0, Number(snap.hp));
    const st = snap.stages || {};
    fighter.stages = {
      atk: Number(st.atk ?? 0),
      def: Number(st.def ?? 0),
      spAtk: Number(st.sp_atk ?? st.spAtk ?? 0),
      spDef: Number(st.sp_def ?? st.spDef ?? 0),
      spd: Number(st.spd ?? 0),
      acc: Number(st.acc ?? 0),
    };
    const sp = snap.special || {};
    fighter.shield = Number(sp.shield_round_end ?? sp.shield ?? 0);
    fighter.barrier = Number(sp.barrier_round_end ?? sp.barrier ?? 0);
    const {statuses, effects, traitState, sideStatePatch, hasAuthSigns} = translateStatusesAndEffects(
      snap.statuses, snap.signs, fighter.maxHp, fighter.monsterId,
    );
    // Authoritative 3788 混元天尊 辛 HP from special.other:
    // "20" = start-of-turn Xin HP, "21" = end-of-turn live Xin HP, "24" = Xin max HP.
    // When "24"/"20" is present without "21", Xin died during or prior to this turn (n = 0).
    if (fighter.monsterId === 3788 && sp.other && typeof sp.other === 'object') {
      const xinMax = Math.max(1, Number(sp.other['24'] ?? fighter.maxHp) || fighter.maxHp);
      if (sp.other['21'] != null) {
        const xinHp = Math.max(0, Number(sp.other['21']) || 0);
        traitState['xin:summoned'] = {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0};
        traitState['xin:hp'] = {k: 'counter', a: 1, p: xinMax, l: 0, b: 0, e: 0, n: xinHp};
      } else if ('24' in sp.other || '20' in sp.other) {
        traitState['xin:summoned'] = {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0};
        traitState['xin:hp'] = {k: 'counter', a: 1, p: xinMax, l: 0, b: 0, e: 0, n: 0};
      }
    }
    fighter.statuses = statuses;
    const prevInferred = (fighter.effects || []).filter(e => e && e.inferredFromHistory);
    fighter.effects = prevInferred.length ? [...effects, ...prevInferred] : effects;
    fighter._hasAuthSigns = hasAuthSigns;
    fighter._serverTs ??= {};
    fighter._serverClearedTraitKeys ??= new Set();
    fighter._teamTraitPatches = [];
    if (fighter.monsterId === 4354 && !('sate:dust' in traitState)) {
      delete fighter._serverTs['sate:dust'];
    }
    if (hasAuthSigns) {
      for (const ck of ABSENCE_CLEARED_TRAIT_KEYS) {
        if (!(ck in traitState)) {
          delete fighter.traitState[ck];
          delete fighter._serverTs[ck];
          fighter._serverClearedTraitKeys.add(ck);
        }
      }
      if (fighter.monsterId === 4500 && !('wuxin:scales' in traitState)) {
        delete fighter.traitState['wuxin:scales'];
        delete fighter._serverTs['wuxin:scales'];
        fighter._serverClearedTraitKeys.add('wuxin:scales');
      }
    }
    const prevZyLd = fighter.monsterId === 4421 ? Number(fighter.traitState?.['zy:ld']?.n ?? 0) : 0;
    for (const [tk, tv] of Object.entries(traitState)) {
      fighter.traitState[tk] = structuredClone(tv);
      fighter._serverTs[tk] = structuredClone(tv);
      fighter._serverClearedTraitKeys.delete(tk);
    }
    // 4421 赤胆游龙·赵云: gaining 龙胆 (Sign 24) grants 2-turn high-priority soul status immunity (`zy:ldImm`)
    // at battlePhaseEnd; tick it down on turns without a Longdan gain and clear on faint.
    if (fighter.monsterId === 4421) {
      const curZyLd = Number(fighter.traitState?.['zy:ld']?.n ?? 0);
      if ((fighter.hp ?? 0) <= 0) {
        delete fighter.traitState['zy:ldImm'];
        delete fighter._serverTs['zy:ldImm'];
        fighter._serverClearedTraitKeys.add('zy:ldImm');
      } else if (curZyLd > prevZyLd) {
        const imm = {k: 'custom', a: 1, l: 2};
        fighter.traitState['zy:ldImm'] = imm;
        fighter._serverTs['zy:ldImm'] = {...imm};
        fighter._serverClearedTraitKeys.delete('zy:ldImm');
      } else if ((fighter.traitState?.['zy:ldImm']?.l ?? 0) > 0) {
        const nextL = fighter.traitState['zy:ldImm'].l - 1;
        if (nextL > 0) {
          fighter.traitState['zy:ldImm'] = {k: 'custom', a: 1, l: nextL};
          fighter._serverTs['zy:ldImm'] = {k: 'custom', a: 1, l: nextL};
        } else {
          delete fighter.traitState['zy:ldImm'];
          delete fighter._serverTs['zy:ldImm'];
          fighter._serverClearedTraitKeys.add('zy:ldImm');
        }
      }
    }
    // Sign 205 (辰律) is emitted on the active teammate while 4946 万霆神律·雷伊 is on bench;
    // mirror counter:chenlv onto the team's 4946 so replaySim tracks it across switches.
    if (traitState['counter:chenlv'] && state?.teams?.[side] && fighter.monsterId !== 4946) {
      const leiyi = state.teams[side].find(m => m && m.monsterId === 4946);
      if (leiyi) {
        leiyi.traitState ??= {};
        leiyi._serverTs ??= {};
        leiyi.traitState['counter:chenlv'] = structuredClone(traitState['counter:chenlv']);
        leiyi._serverTs['counter:chenlv'] = structuredClone(traitState['counter:chenlv']);
        fighter._teamTraitPatches.push({
          monsterId: 4946,
          traitState: {'counter:chenlv': structuredClone(traitState['counter:chenlv'])},
        });
      }
    }
    if (state != null && side != null && (hasAuthSigns || Object.keys(sideStatePatch).length > 0)) {
      applySideSignPatch(state, side, sideStatePatch, hasAuthSigns);
    }
    if (snap.btl_elemtype) {
      fighter.type = Number(snap.btl_elemtype);
    } else if (fighter.monsterId === 3311 && Array.isArray(snap.signs)) {
      const sg227 = snap.signs.find(x => Number(x.id) === 227);
      if (sg227) {
        fighter.type = Number(sg227.lv ?? 0) >= 100 ? 223 : 65;
      }
    }
    if (validSkills(snap.skills).length) {
      syncMovesFromServer(fighter, snap.skills, monsterById, {revealAllMoves, lockedSkills: snap.locked_skills});
    } else if (revealAllMoves && Array.isArray(snap.locked_skills)) {
      applyServerLockedSkills(fighter, snap.locked_skills);
    }
  }
  if (petMeta) {
    const initSkills = validSkills(petMeta.initial_skills).length ? petMeta.initial_skills : petMeta.skills;
    if (revealAllMoves && (!fighter.moves || fighter.moves.length === 0) && validSkills(initSkills).length) {
      const mon = monsterById.get(fighter.monsterId) ?? null;
      fighter.moves = tagMovesWithFifth(initSkills, mon);
    }
    if (petMeta.resistance?.enabled) {
      fighter.resistance = translateResistance(petMeta.resistance);
    }
  }
}

function clearSwitchedOutState(f) {
  if (!f) return;
  f.stages = {atk: 0, def: 0, spAtk: 0, spDef: 0, spd: 0, acc: 0};
  f.statuses = [];
  f.effects = [];
  f.shield = 0;
  f.barrier = 0;
  f.turnsOnField = 0;
  f._hasAuthSigns = false;
  if (f._serverTs) {
    for (const k of SWITCH_CLEARED_SERVER_TRAIT_KEYS) {
      delete f._serverTs[k];
      if (f.traitState) delete f.traitState[k];
    }
  }
}

function isActionFailed(act) {
  return Boolean(
    act && (
      (Array.isArray(act.skill_result) && act.skill_result.includes(1) && !act.skill_result.includes(2) && !(Number(act.damage ?? 0) > 0)) ||
      (Number(act.skill_id ?? 0) > 0 && act.atk_times === 0)
    ),
  );
}

/**
 * Create a real hydrated simulator battle for Single-Source-of-Truth Observed Replay.
 * All 67 spirits' entry auras, skill afterAttack effects, soul traits, two-life flags,
 * round clears, and turn/delay expirations come directly from `simulator/engine.mjs`.
 */
function createObservedReplaySim(state, sideIdx, ctx) {
  if (!state?.teams?.[0]?.length || !state?.teams?.[1]?.length) return null;
  const teamCfgs = [
    state.teams[0].map(f => buildSimFighterConfig(f, sideIdx === 0, ctx)),
    state.teams[1].map(f => buildSimFighterConfig(f, sideIdx === 1, ctx)),
  ];
  const sim = createBattle({
    teams: teamCfgs,
    active: [...state.active],
    seed: 1,
    mode: 'experimental',
    maxRounds: state.maxRounds || 50,
    challenger: state.challenger ?? 0,
    skipLimitations: true,
  }, ctx.data);
  for (let s = 0; s < 2; s++) {
    for (let k = 0; k < state.teams[s].length; k++) {
      const lf = state.teams[s][k];
      const sf = sim.teams[s][k];
      if (!lf || !sf) continue;
      sf.maxHp = Math.max(1, Number(lf.maxHp || sf.maxHp));
      sf.hp = Math.max(0, Math.min(sf.maxHp, Number(lf.hp ?? sf.maxHp)));
      if (lf.type) {
        if (sf.type && Number(lf.type) !== Number(sf.type)) sf.baseType ??= sf.type;
        sf.type = Number(lf.type);
      }
    }
  }
  markObservedInitialEffects(sim);
  return sim;
}

function buildObservedTurnInput(turnRec, state, activeBefore, hpBefore, ctx) {
  const switches = [];
  const skills = [];
  const switchSeenSides = new Set();
  for (const a of turnRec.actions || []) {
    const sIdx = a.side === 'enemy' ? 1 : 0;
    if (a.action_type === 'switch') {
      const slot = findPetSlot(state.teams[sIdx], {
        catchTime: Number(a.to_catch_time ?? 0),
        petId: Number(a.to_pet_id ?? 0),
      });
      if (slot >= 0) {
        const hasSkillSameTurn = (turnRec.actions || []).some(
          x => x.side === a.side && (x.action_type === 'skill' || x.action_type === 'item'),
        );
        const oppActiveBefore = state.teams?.[1 - sIdx]?.[activeBefore?.[1 - sIdx]];
        const isStarterExpel = Number(turnRec.turn ?? 0) === 1 && oppActiveBefore?.monsterId === 3788;
        const aliveBefore = Number(hpBefore?.[sIdx] ?? 1) > 0;
        switches.push({
          side: sIdx,
          slot,
          forced: Boolean(!aliveBefore),
          expelled: Boolean(aliveBefore && (hasSkillSameTurn || isStarterExpel)),
          hp: a.hp != null ? Number(a.hp) : null,
          maxHp: a.max_hp ? Number(a.max_hp) : null,
        });
        switchSeenSides.add(sIdx);
      }
    } else if (a.action_type === 'skill') {
      const sid = Number(a.skill_id ?? 0);
      if (sid > 0) {
        skills.push({
          side: sIdx,
          moveId: sid,
          failed: isActionFailed(a),
          voided: Boolean(Array.isArray(a.skill_result) && a.skill_result.includes(1)),
          damage: Number(a.damage ?? 0),
          crit: Boolean(a.crit || a.is_crit),
          targetHpAfter: a.target_hp != null ? Number(a.target_hp) : null,
          attackerHpAfter: a.attacker_hp != null ? Number(a.attacker_hp) : null,
          attackerStages: a.stages || null,
        });
      }
    }
  }
  // Implicit switch (when hpRec.pet_id changed without an explicit switch action)
  for (const sName of ['player', 'enemy']) {
    const sIdx = sName === 'enemy' ? 1 : 0;
    if (switchSeenSides.has(sIdx)) continue;
    const hpRec = turnRec.hp?.[sName];
    if (hpRec?.pet_id) {
      const slot = findPetSlot(state.teams[sIdx], {petId: Number(hpRec.pet_id)});
      if (slot >= 0 && slot !== activeBefore[sIdx]) {
        switches.push({
          side: sIdx,
          slot,
          forced: Boolean(Number(hpBefore?.[sIdx] ?? 1) <= 0),
          hp: hpRec.hp != null ? Number(hpRec.hp) : null,
          maxHp: hpRec.max_hp ? Number(hpRec.max_hp) : null,
        });
      }
    }
  }

  const endSnapshots = [null, null];
  const lockedBenchSlots = [null, null];
  for (const sName of ['player', 'enemy']) {
    const sIdx = sName === 'enemy' ? 1 : 0;
    const f = state.teams[sIdx][state.active[sIdx]];
    const rawSnap = turnRec.state?.[sName] || turnRec.hp?.[sName];
    const benchList = Array.isArray(rawSnap?.bench_hp) ? rawSnap.bench_hp : null;
    if (benchList) {
      const locked = [];
      for (const b of benchList) {
        if (Number(b.is_lock ?? 0) === 1) {
          const slot = findPetSlot(state.teams[sIdx], {
            catchTime: Number(b.catch_time ?? b.id ?? 0),
            petId: Number(b.pet_id ?? 0),
          });
          if (slot >= 0) locked.push(slot);
        }
      }
      lockedBenchSlots[sIdx] = locked;
    }
    if (!f) continue;
    const actType = (turnRec.actions || []).find(a => a.side === sName && a.action_type === 'skill' && a.pet_type)?.pet_type;
    if (actType && Number(actType) > 0) f.type = Number(actType);
    const authEffects = (f.effects || []).filter(e => e && !e.inferredFromHistory);
    endSnapshots[sIdx] = {
      hp: f.hp,
      maxHp: f.maxHp,
      stages: f.stages,
      shield: f.shield,
      barrier: f.barrier,
      statuses: f.statuses,
      type: f.type,
      moves: Array.isArray(f.moves) ? f.moves.map(m => ({id: m.id, pp: m.pp, maxPp: m.maxPp})) : null,
      effects: authEffects,
      traitState: f._serverTs && Object.keys(f._serverTs).length ? structuredClone(f._serverTs) : null,
      clearedTraitKeys: f._serverClearedTraitKeys?.size ? [...f._serverClearedTraitKeys] : null,
      teamTraitPatches: f._teamTraitPatches?.length ? structuredClone(f._teamTraitPatches) : null,
      hasAuthStatuses: Boolean(rawSnap && (rawSnap.statuses != null || rawSnap.signs != null)),
    };
  }
  return {
    round: Number(turnRec.turn ?? 1),
    switches,
    skills,
    endSnapshots,
    lockedBenchSlots,
  };
}

function syncReplayStateToLiveState(replaySim, state) {
  if (!replaySim || !state?.teams) return;
  for (let s = 0; s < 2; s++) {
    for (let k = 0; k < state.teams[s].length; k++) {
      const lf = state.teams[s][k];
      const sf = replaySim.teams?.[s]?.[k];
      if (!lf || !sf) continue;
      const legacyTs = lf.traitState && Object.keys(lf.traitState).length ? lf.traitState : null;
      const serverTs = lf._serverTs && Object.keys(lf._serverTs).length ? lf._serverTs : null;
      const clearedKeys = lf._serverClearedTraitKeys;
      lf.traitState = sf.traitState ? structuredClone(sf.traitState) : {};
      if (clearedKeys && clearedKeys.size) {
        for (const ck of clearedKeys) delete lf.traitState[ck];
      }
      if (legacyTs) {
        // Fallback preserve non-sign fields if replay didn't populate them
        for (const [tk, tv] of Object.entries(legacyTs)) {
          if (lf.traitState[tk] === undefined && !clearedKeys?.has(tk)) {
            lf.traitState[tk] = structuredClone(tv);
          }
        }
      }
      if (serverTs) {
        // Authoritative server signs always win over replay inference
        for (const [tk, tv] of Object.entries(serverTs)) {
          lf.traitState[tk] = structuredClone(tv);
        }
      }
      if (Array.isArray(sf.moves) && Array.isArray(lf.moves)) {
        const simById = new Map(sf.moves.map(m => [Number(m.id), m]));
        for (const lm of lf.moves) {
          const sm = simById.get(Number(lm.id));
          if (!sm) continue;
          if (sm.maxPp === 0) lm.maxPp = 0;
          if (sm.locked) lm.locked = true;
        }
      }
      if (k === state.active[s]) {
        const authFx = (lf.effects || []).filter(e => e && !e.inferredFromHistory);
        const hasAuth48 = authFx.some(e => e.id === 48 || e.immuneStatus);
        const authSignIds = new Set(authFx.filter(e => e.signId != null).map(e => e.signId));
        const authOps = new Set(authFx.map(e => e.spec?.op).filter(Boolean));
        const inferredFx = (sf.effects || [])
          .filter(e => {
            if (!e || e._serverAuth) return false;
            if (hasAuth48 && (e.id === 48 || e.immuneStatus)) return false;
            if (e.signId != null && authSignIds.has(e.signId)) return false;
            if (e.spec?.op && authOps.has(e.spec.op)) return false;
            if (lf._hasAuthSigns && e.spec?.op && AUTH_SIGN_EFFECT_OPS.has(e.spec.op)) return false;
            return true;
          })
          .map(e => ({...e, inferredFromHistory: true}));
        lf.effects = [...authFx, ...inferredFx];
      } else {
        lf.effects = (lf.effects || []).filter(e => e && !e.inferredFromHistory);
      }
    }
  }
  if (Array.isArray(replaySim.sideState)) {
    state.sideState = structuredClone(replaySim.sideState);
  }
  if (Array.isArray(replaySim.qilingBanished)) {
    state.qilingBanished = structuredClone(replaySim.qilingBanished);
  }
  if (Array.isArray(state._serverSideState) || Array.isArray(state._serverClearedSideKeys)) {
    state.sideState ??= [{}, {}];
    for (let s = 0; s < 2; s++) {
      const ss = state.sideState[s] || (state.sideState[s] = {});
      const cleared = state._serverClearedSideKeys?.[s];
      if (cleared && cleared.size) {
        for (const ck of cleared) delete ss[ck];
      }
      const authSs = state._serverSideState?.[s];
      if (authSs) {
        for (const [k, v] of Object.entries(authSs)) {
          if (k === 'oscarBlessings') {
            ss.oscarBlessings = {...(ss.oscarBlessings || {}), ...v};
          } else {
            ss[k] = structuredClone(v);
          }
        }
      }
    }
  }
}

function makeReplayTurnSig(turnRec) {
  const acts = (turnRec?.actions || [])
    .map(a => `${a.action_type}:${a.side}:${a.skill_id ?? 0}:${a.damage ?? 0}:${a.to_pet_id ?? 0}:${a.atk_times ?? ''}:${a.target_hp ?? ''}`)
    .join(',');
  const ps = turnRec?.state?.player || turnRec?.hp?.player;
  const es = turnRec?.state?.enemy || turnRec?.hp?.enemy;
  const stStr = s => s ? `${s.hp ?? ''}/${s.max_hp ?? ''}:${JSON.stringify(s.stages || '')}` : '';
  return `${turnRec?.turn ?? 0}|${acts}|${stStr(ps)}|${stStr(es)}`;
}

// Infer host/challenger identity from authoritative packet flags or observable in-battle tiebreaks.
// Peak Arena 2503 always sends be_challenged=0, so challenger stays unknown (challengerKnown=false)
// until an unambiguous tiebreak occurs (e.g., both sides active on forced-first 694 -> host moves first).
function inferObservedChallenger(battle, moveById) {
  if (Number(battle?.be_challenged ?? 0) !== 0) {
    return {challenger: 1, challengerKnown: true};
  }
  const ffUntil = [-1, -1];
  for (const t of battle?.turns || []) {
    const turnNum = Number(t?.turn ?? 0);
    const acts = t?.actions || [];
    const skills = acts.filter(a => a.action_type === 'skill' && Number(a.skill_id ?? 0) > 0);
    if (skills.length === 2 && turnNum <= ffUntil[0] && turnNum <= ffUntil[1]) {
      const m0 = moveById?.get(Number(skills[0].skill_id));
      const m1 = moveById?.get(Number(skills[1].skill_id));
      if (m0 && m1 && Number(m0.Category) !== 4 && Number(m1.Category) !== 4) {
        const hostSide = skills[0].side === 'enemy' ? 1 : 0;
        return {challenger: 1 - hostSide, challengerKnown: true};
      }
    }
    for (const a of acts) {
      const s = a.side === 'enemy' ? 1 : 0;
      if (a.action_type === 'switch') {
        ffUntil[s] = -1;
      } else if (a.action_type === 'skill') {
        const mv = moveById?.get(Number(a.skill_id ?? 0));
        const se = Array.isArray(mv?.SideEffect)
          ? mv.SideEffect.map(Number)
          : String(mv?.SideEffect || '').split(/[\s,]+/).filter(Boolean).map(Number);
        if (se.includes(694)) ffUntil[s] = turnNum + 2;
      }
    }
  }
  return {challenger: 0, challengerKnown: false};
}

function makeReplayBattleKey(battle, side, obsMode, teams, active) {
  const tSig = sideIdx => (teams[sideIdx] || [])
    .map(f => `${f.monsterId}:${f.catchTime}:${f.maxHp}`)
    .join(',');
  return `${battle.battle_id ?? 0}|${side}|${obsMode}|${battle.be_challenged ?? 0}|${active[0]},${active[1]}|${tSig(0)}|${tSig(1)}`;
}

function findPetSlot(team, {catchTime = 0, petId = 0} = {}) {
  if (catchTime) {
    const i = team.findIndex(p => p.catchTime === catchTime);
    if (i >= 0) return i;
  }
  if (petId) {
    const i = team.findIndex(p => p.monsterId === petId);
    if (i >= 0) return i;
  }
  return -1;
}

function resolveActionIndex(team, activeSlot, action, moveById) {
  if (!action) return null;
  const f = team[activeSlot];
  if (action.action_type === 'switch') {
    const slot = findPetSlot(team, {
      catchTime: Number(action.to_catch_time ?? 0),
      petId: Number(action.to_pet_id ?? 0),
    });
    return slot >= 0 ? 7 + slot : null;
  }
  if (action.action_type === 'item') {
    const ch = Number(action.change_hp ?? 0);
    const name = String(action.item_name || '');
    if (ch > 0 || name.includes('体力')) return 5;
    return 6;
  }
  if (action.action_type === 'skill' && f) {
    const sid = Number(action.skill_id ?? 0);
    const reg = f.moves.filter(m => !m.fifth);
    const fifth = f.moves.find(m => m.fifth);
    if (fifth && fifth.id === sid) return 4;
    const ri = reg.findIndex(m => m.id === sid);
    if (ri >= 0 && ri < 4) return ri;
  }
  return null;
}

function inferTakenAction(turnRec, side, team, activeSlot, moveById) {
  const acts = (turnRec.actions || []).filter(a => a.side === side);
  if (!acts.length) return null;
  // Prefer switch -> item -> skill matching turn order priority
  for (const kind of ['switch', 'item', 'skill']) {
    const a = acts.find(x => x.action_type === kind);
    if (a) return {idx: resolveActionIndex(team, activeSlot, a, moveById), action: a};
  }
  return null;
}

function applyBenchHpList(team, benchList, liveView, isFoe) {
  if (!Array.isArray(benchList) || !benchList.length) return;
  for (const b of benchList) {
    const ct = Number(b.catch_time ?? b.id ?? 0);
    const pid = Number(b.pet_id ?? 0);
    const slot = findPetSlot(team, {catchTime: ct, petId: pid});
    if (slot < 0) continue;
    const f = team[slot];
    const maxHp = Number(b.max_hp ?? 0);
    const hp = Math.max(0, Number(b.hp ?? f.hp));
    if (maxHp > 0) {
      f.maxHp = maxHp;
      f.hp = Math.min(hp, maxHp);
    } else if (hp === 0) {
      f.hp = 0;
    }
    if (isFoe && liveView) {
      if (f.hp <= 0) {
        liveView.lastSeenHp[slot] = 0;
      } else if (liveView.revealed[slot]) {
        liveView.lastSeenHp[slot] = f.hp;
        liveView.lastSeenMaxHp[slot] = f.maxHp;
      }
    }
  }
}

function updateTurnMemory(liveView, turnRec, teams, activeBefore, ctx, side = 'player') {
  const {moveById} = ctx;
  const selfName = side === 'enemy' ? 'enemy' : 'player';
  const foeName = side === 'enemy' ? 'player' : 'enemy';
  const selfIdx = side === 'enemy' ? 1 : 0;
  const foeIdx = 1 - selfIdx;
  const acts = turnRec.actions || [];
  const skillActs = acts.filter(a => a.action_type === 'skill');
  const firstSkill = skillActs[0] || null;

  const mySkill = skillActs.find(a => a.side === selfName) || null;
  const foeSkill = skillActs.find(a => a.side === foeName) || null;
  const myItem = acts.find(a => a.side === selfName && a.action_type === 'item') || null;
  const foeItem = acts.find(a => a.side === foeName && a.action_type === 'item') || null;
  const mySw = acts.find(a => a.side === selfName && a.action_type === 'switch') || null;
  const foeSw = acts.find(a => a.side === foeName && a.action_type === 'switch') || null;

  const foeSlotBefore = activeBefore[foeIdx];
  const mySlotBefore = activeBefore[selfIdx];

  // Track opponent revealed moves, skill cast counts, & last-seen HP
  if (mySkill?.skill_id && liveView.selfCastCounts && mySlotBefore < liveView.selfCastCounts.length) {
    liveView.selfCastCounts[mySlotBefore] += 1;
  }
  if (foeSkill?.skill_id) {
    if (liveView.revealedMoves[foeSlotBefore]) {
      liveView.revealedMoves[foeSlotBefore].add(Number(foeSkill.skill_id));
    }
    if (liveView.foeCastCounts && foeSlotBefore < liveView.foeCastCounts.length) {
      liveView.foeCastCounts[foeSlotBefore] += 1;
    }
  }
  if (foeSw) {
    const newSlot = findPetSlot(teams[foeIdx], {
      catchTime: Number(foeSw.to_catch_time ?? 0),
      petId: Number(foeSw.to_pet_id ?? 0),
    });
    if (newSlot >= 0) {
      liveView.revealed[newSlot] = true;
      liveView.lastSeenHp[newSlot] = Number(foeSw.hp ?? teams[foeIdx][newSlot].hp);
      liveView.lastSeenMaxHp[newSlot] = Number(foeSw.max_hp ?? teams[foeIdx][newSlot].maxHp);
    }
  }

  // Equal-priority speed relation inference
  let equalPrioRace = 0;
  let selfWentFirst = 0;
  if (mySkill && foeSkill && firstSkill) {
    selfWentFirst = firstSkill.side === selfName ? 1 : -1;
    const mvMy = moveById.get(Number(mySkill.skill_id));
    const mvFoe = moveById.get(Number(foeSkill.skill_id));
    const prMy = mySkill.priority ?? mvMy?.Priority ?? 0;
    const prFoe = foeSkill.priority ?? mvFoe?.Priority ?? 0;
    if (prMy === prFoe) {
      equalPrioRace = 1;
      const key = `${mySlotBefore}:${foeSlotBefore}`;
      const mySt = teams[selfIdx][mySlotBefore]?.stages?.spd ?? 0;
      const foeSt = teams[foeIdx][foeSlotBefore]?.stages?.spd ?? 0;
      if (selfWentFirst > 0 && mySt <= foeSt) liveView.speedRel.set(key, 1);
      else if (selfWentFirst < 0 && mySt >= foeSt) liveView.speedRel.set(key, -1);
    }
  } else if (firstSkill) {
    selfWentFirst = firstSkill.side === selfName ? 1 : -1;
  }

  const foeMv = foeSkill ? moveById.get(Number(foeSkill.skill_id)) : null;
  const foeCat = foeMv ? Number(foeMv.Category) : 0;
  const myMaxHp = Math.max(1, teams[selfIdx][mySlotBefore]?.maxHp ?? 1);
  const foeMaxHp = Math.max(1, teams[foeIdx][foeSlotBefore]?.maxHp ?? 1);

  const foeDmgRatio = Math.min(2, Number(foeSkill?.damage ?? 0) / myMaxHp);
  const selfDmgRatio = Math.min(2, Number(mySkill?.damage ?? 0) / foeMaxHp);
  liveView.lastTurn = {
    hasPrev: 1,
    selfWentFirst,
    equalPrioRace,
    foePhys: foeCat === 1 ? 1 : 0,
    foeSpec: foeCat === 2 ? 1 : 0,
    foeStatus: foeCat === 4 ? 1 : 0,
    foeSwitchOrItem: (foeSw || foeItem) ? 1 : 0,
    foeMovePrio: foeMv ? Number(foeMv.Priority ?? 0) / 5 : 0,
    foeDmgDealtRatio: foeDmgRatio,
    selfDmgDealtRatio: selfDmgRatio,
    selfSwitched: mySw ? 1 : 0,
    foeSwitched: foeSw ? 1 : 0,
  };

  const isSkillFailedAction = (act) => Boolean(
    act && (
      (Array.isArray(act.skill_result) && act.skill_result.includes(1)) ||
      (Number(act.skill_id ?? 0) > 0 && act.atk_times === 0)
    )
  );
  if (!Array.isArray(liveView.history)) liveView.history = [];
  liveView.history.unshift({
    valid: 1,
    mySlot: mySlotBefore,
    foeSlot: foeSlotBefore,
    myPetId: Number(teams[selfIdx][mySlotBefore]?.monsterId ?? 0),
    foePetId: Number(teams[foeIdx][foeSlotBefore]?.monsterId ?? 0),
    myActKind: mySkill ? 0 : (mySw ? 1 : (myItem ? 2 : 3)),
    foeActKind: foeSkill ? 0 : (foeSw ? 1 : (foeItem ? 2 : 3)),
    myMoveId: mySkill?.skill_id ? Number(mySkill.skill_id) : 0,
    foeMoveId: foeSkill?.skill_id ? Number(foeSkill.skill_id) : 0,
    selfWentFirst,
    equalPrioRace,
    selfDmgRatio,
    foeDmgRatio,
    selfDied: (teams[selfIdx][mySlotBefore]?.hp ?? 1) <= 0 ? 1 : 0,
    foeDied: (teams[foeIdx][foeSlotBefore]?.hp ?? 1) <= 0 ? 1 : 0,
    mySkillFailed: isSkillFailedAction(mySkill) ? 1 : 0,
    foeSkillFailed: isSkillFailedAction(foeSkill) ? 1 : 0,
  });
  if (liveView.history.length > HISTORY_LEN) {
    liveView.history.length = HISTORY_LEN;
  }

  for (let k = 0; k < teams[foeIdx].length; k++) {
    if (teams[foeIdx][k].hp <= 0) liveView.lastSeenHp[k] = 0;
  }
}

export function createTranslatorContext({monsterVocabOverride = null, moveVocabOverride = null} = {}) {
  const data = loadData({dataRoot: defaultDataRoot()});
  const {roster, monsterVocab, moveVocab} = loadReadyRoster(data);
  const resolvedMonsterVocab = buildVocabMap(monsterVocabOverride) ?? monsterVocab;
  const resolvedMoveVocab = buildVocabMap(moveVocabOverride) ?? moveVocab;
  const moveById = new Map(data.moves.map(m => [m.ID, m]));
  const monsterById = new Map(data.monsters.map(m => [m.ID, m]));
  const publicMoveIdsByMonster = new Map(roster.map(r => [r.id, r.moveIds]));
  const rosterById = new Map(roster.map(r => [r.id, r]));
  return {
    data,
    roster,
    rosterById,
    monsterVocab: resolvedMonsterVocab,
    moveVocab: resolvedMoveVocab,
    moveById,
    monsterById,
    publicMoveIdsByMonster,
  };
}

/**
 * Reconstruct decision-point observations sequentially across all turns of a captured battle.
 * Returns `{steps: [{round, phase, obs, labels, taken_action, taken_label, revealed_slots, active_pets}], team_size, obs_mode}`.
 */
export function translateBattleReplay(battle, ctx, {side = 'player', obsMode = 'live', onTurnAudit = null, skipEncode = false} = {}) {
  const sideIdx = side === 'enemy' ? 1 : 0;
  const foeIdx = 1 - sideIdx;
  const pInfo = battle?.players?.player || {};
  const eInfo = battle?.players?.enemy || {};
  const pPets = pInfo.pets || [];
  const ePets = eInfo.pets || [];
  const K = Math.max(1, pPets.length, ePets.length);

  const pSuit = toSuitId(pInfo);
  const eSuit = toSuitId(eInfo);

  // Initialize teams: enemy pets start unrevealed & full HP unless revealed at opening
  const teams = [
    pPets.map(p => makeFighter(p, pSuit, {data: ctx.data, monsterById: ctx.monsterById, revealed: true, forceFullHp: true})),
    ePets.map(p => makeFighter(p, eSuit, {data: ctx.data, monsterById: ctx.monsterById, revealed: false, forceFullHp: true})),
  ];

  // Determine starter pets from battle_begin event (or fallback to slot 0)
  const beginEv = (battle.events || []).find(ev => ev.type === 'battle_begin');
  let act0 = beginEv ? findPetSlot(teams[0], {petId: Number(beginEv.player_pet ?? 0)}) : 0;
  let act1 = beginEv ? findPetSlot(teams[1], {petId: Number(beginEv.enemy_pet ?? 0)}) : 0;
  if (act0 < 0) act0 = 0;
  if (act1 < 0) act1 = 0;
  const active = [act0, act1];

  // Apply initial starter metadata (skills/resistance for revealed starters; enemy moves stay hidden in live mode)
  if (pPets[act0]) {
    applyPetSnapshot(teams[0][act0], null, pPets[act0], ctx.monsterById, {revealAllMoves: sideIdx === 0 || obsMode !== 'live'});
  }
  if (ePets[act1]) {
    applyPetSnapshot(teams[1][act1], null, ePets[act1], ctx.monsterById, {revealAllMoves: sideIdx === 1 || obsMode !== 'live'});
  }

  const liveView = {
    K,
    revealed: new Array(teams[foeIdx].length).fill(obsMode !== 'live'),
    lastSeenHp: teams[foeIdx].map(f => f.maxHp),
    lastSeenMaxHp: teams[foeIdx].map(f => f.maxHp),
    revealedMoves: Array.from({length: teams[foeIdx].length}, () => new Set()),
    selfCastCounts: new Array(teams[sideIdx].length).fill(0),
    foeCastCounts: new Array(teams[foeIdx].length).fill(0),
    speedRel: new Map(),
    history: [],
    lastTurn: {
      hasPrev: 0, selfWentFirst: 0, equalPrioRace: 0,
      foePhys: 0, foeSpec: 0, foeStatus: 0, foeSwitchOrItem: 0,
      foeMovePrio: 0, foeDmgDealtRatio: 0, selfDmgDealtRatio: 0,
      selfSwitched: 0, foeSwitched: 0,
    },
  };
  liveView.revealed[active[foeIdx]] = true;

  const inferredChallenger = inferObservedChallenger(battle, ctx.moveById);
  const state = {
    round: 0,
    maxRounds: K > 1 ? 50 : 10,
    challenger: inferredChallenger.challenger,
    challengerKnown: inferredChallenger.challengerKnown,
    phase: 'battle',
    pendingSwitch: [false, false],
    teams,
    active,
    fighters: [teams[0][active[0]], teams[1][active[1]]],
    sideState: [{}, {}],
    result: null,
  };

  const encCtx = {
    data: ctx.data,
    monsterVocab: ctx.monsterVocab,
    moveVocab: ctx.moveVocab,
    moveById: ctx.moveById,
    monsterById: ctx.monsterById,
    publicMoveIdsByMonster: ctx.publicMoveIdsByMonster,
    teamSize: K,
    obsMode,
  };

  const buildLabels = () => {
    const f = state.teams[sideIdx][state.active[sideIdx]];
    const reg = f.moves.filter(m => !m.fifth);
    const fifth = f.moves.find(m => m.fifth);
    const out = [];
    for (let i = 0; i < 4; i++) {
      const m = reg[i];
      out.push(m ? `${ctx.moveById.get(m.id)?.Name ?? m.id} (PP:${m.pp})` : '-');
    }
    out.push(fifth ? `第五:${ctx.moveById.get(fifth.id)?.Name ?? fifth.id} (PP:${fifth.pp})` : '-');
    out.push('体力药剂', '活力药剂');
    for (let k = 0; k < K; k++) {
      const tm = state.teams[sideIdx][k];
      out.push(tm ? `切:${tm.name} (${tm.hp}/${tm.maxHp})` : '-');
    }
    return out;
  };

  const steps = [];
  const turns = battle.turns || [];
  const replaySim = createObservedReplaySim(state, sideIdx, ctx);
  if (replaySim) syncReplayStateToLiveState(replaySim, state);

  for (let ti = 0; ti < turns.length; ti++) {
    const turnRec = turns[ti];
    state.round = Math.max(0, Number(turnRec.turn ?? ti + 1) - 1);

    // Determine whether this turn starts with a forced replacement switch
    // (either previous turn left hp<=0 OR the same side both switched AND used a skill/item in this turn)
    const selfTeam = state.teams[sideIdx];
    const selfActive = selfTeam[state.active[sideIdx]];
    const sideActs = (turnRec.actions || []).filter(a => a.side === side);
    const switchAct = sideActs.find(a => a.action_type === 'switch');
    const postSwitchAct = sideActs.find(a => a.action_type === 'skill' || a.action_type === 'item');
    const isForcedSwitch = Boolean(switchAct && ((selfActive && selfActive.hp <= 0) || postSwitchAct));

    if (isForcedSwitch) {
      if (selfActive) selfActive.hp = 0;
      state.phase = 'switch';
      state.pendingSwitch[sideIdx] = true;
      if (!skipEncode) {
        const obsSwitch = encodeObservation(state, sideIdx, encCtx, obsMode === 'live' ? liveView : null);
        const swIdx = resolveActionIndex(selfTeam, state.active[sideIdx], switchAct, ctx.moveById);
        const labelsSw = buildLabels();
        steps.push({
          round: Number(turnRec.turn ?? ti + 1),
          phase: 'switch',
          obs: obsSwitch,
          labels: labelsSw,
          taken_action: swIdx,
          taken_label: swIdx != null ? labelsSw[swIdx] : null,
          revealed_slots: [...liveView.revealed],
          active_pets: [state.teams[0][state.active[0]]?.monsterId ?? 0, state.teams[1][state.active[1]]?.monsterId ?? 0],
        });
      }
      // Apply the switch immediately before encoding the battle decision for this turn
      const toSlot = findPetSlot(selfTeam, {
        catchTime: Number(switchAct.to_catch_time ?? 0),
        petId: Number(switchAct.to_pet_id ?? 0),
      });
      if (toSlot >= 0) {
        clearSwitchedOutState(selfTeam[state.active[sideIdx]]);
        state.active[sideIdx] = toSlot;
        state.fighters[sideIdx] = selfTeam[toSlot];
        if (switchAct.hp != null) selfTeam[toSlot].hp = Number(switchAct.hp);
        if (switchAct.max_hp) selfTeam[toSlot].maxHp = Number(switchAct.max_hp);
        const rawSelfList = sideIdx === 0 ? pPets : ePets;
        if (validSkills(switchAct.skills).length) {
          syncMovesFromServer(selfTeam[toSlot], switchAct.skills, ctx.monsterById, {revealAllMoves: true});
        }
        applyPetSnapshot(selfTeam[toSlot], null, rawSelfList[toSlot], ctx.monsterById, {revealAllMoves: true});
        if (replaySim) {
          replayObservedSwitch(replaySim, sideIdx, toSlot, {forced: true, hp: selfTeam[toSlot].hp, maxHp: selfTeam[toSlot].maxHp});
          syncReplayStateToLiveState(replaySim, state);
        }
      }
      state.phase = 'battle';
      state.pendingSwitch[sideIdx] = false;
    }

    // Check if there is a battle-phase decision to make (if not forced-switch-only)
    const nonForcedAct = postSwitchAct || (!isForcedSwitch ? switchAct : null);
    if (nonForcedAct || (selfTeam[state.active[sideIdx]]?.hp > 0 && sideActs.length === 0)) {
      state.phase = 'battle';
      state.pendingSwitch[sideIdx] = false;
      if (!skipEncode) {
        const obs = encodeObservation(state, sideIdx, encCtx, obsMode === 'live' ? liveView : null);
        const taken = nonForcedAct ? resolveActionIndex(selfTeam, state.active[sideIdx], nonForcedAct, ctx.moveById) : null;
        const labels = buildLabels();
        steps.push({
          round: Number(turnRec.turn ?? ti + 1),
          phase: 'battle',
          obs,
          labels,
          taken_action: taken,
          taken_label: taken != null ? labels[taken] : null,
          revealed_slots: [...liveView.revealed],
          active_pets: [state.teams[0][state.active[0]]?.monsterId ?? 0, state.teams[1][state.active[1]]?.monsterId ?? 0],
        });
      }
    }

    // Advance state to end-of-turn for Turn `turnRec.turn`
    const activeBefore = [...state.active];
    const hpBefore = [state.fighters[0]?.hp ?? 0, state.fighters[1]?.hp ?? 0];
    const stagesBefore = [
      {...(state.fighters[0]?.stages || {})},
      {...(state.fighters[1]?.stages || {})},
    ];

    // Apply switches that happened during this turn
    for (const a of turnRec.actions || []) {
      if (a.action_type === 'switch') {
        const sIdx = a.side === 'enemy' ? 1 : 0;
        const slot = findPetSlot(state.teams[sIdx], {
          catchTime: Number(a.to_catch_time ?? 0),
          petId: Number(a.to_pet_id ?? 0),
        });
        if (slot >= 0) {
          const didSwitch = slot !== state.active[sIdx];
          if (didSwitch) {
            clearSwitchedOutState(state.teams[sIdx][state.active[sIdx]]);
            state.active[sIdx] = slot;
            state.fighters[sIdx] = state.teams[sIdx][slot];
            state.teams[sIdx][slot].turnsOnField = 0;
          }
          if (a.hp != null) state.teams[sIdx][slot].hp = Number(a.hp);
          if (a.max_hp) state.teams[sIdx][slot].maxHp = Number(a.max_hp);
          hpBefore[sIdx] = state.teams[sIdx][slot].hp;
          stagesBefore[sIdx] = {...(state.teams[sIdx][slot].stages || {})};
          const rawPetList = sIdx === 0 ? pPets : ePets;
          if (validSkills(a.skills).length) {
            syncMovesFromServer(state.teams[sIdx][slot], a.skills, ctx.monsterById, {revealAllMoves: sIdx === sideIdx || obsMode !== 'live'});
          }
          applyPetSnapshot(state.teams[sIdx][slot], null, rawPetList[slot], ctx.monsterById, {revealAllMoves: sIdx === sideIdx || obsMode !== 'live'});
          if (sIdx === foeIdx) {
            liveView.revealed[slot] = true;
            liveView.lastSeenHp[slot] = state.teams[sIdx][slot].hp;
            liveView.lastSeenMaxHp[slot] = state.teams[sIdx][slot].maxHp;
          }
        }
      } else if (a.action_type === 'skill') {
        const sIdx = a.side === 'enemy' ? 1 : 0;
        const slot = state.active[sIdx];
        const f = state.teams[sIdx][slot];
        const sid = Number(a.skill_id ?? 0);
        if (f && sid) {
          const mv = f.moves.find(m => m.id === sid);
          if (mv && mv.pp > 0) mv.pp = Math.max(0, mv.pp - 1);
          if (sIdx === foeIdx) {
            if (!f.moves.some(m => m.id === sid)) {
              const mon = ctx.monsterById.get(f.monsterId);
              const isFifth = mon ? new Set(skillPools(mon).fifth).has(sid) : false;
              f.moves.push({id: sid, pp: 5, fifth: isFifth});
            }
          }
        }
      }
    }

    // Apply authoritative end-of-turn HP & state snapshots
    for (const sName of ['player', 'enemy']) {
      const sIdx = sName === 'enemy' ? 1 : 0;
      const hpRec = turnRec.hp?.[sName];
      if (hpRec?.pet_id) {
        const slot = findPetSlot(state.teams[sIdx], {petId: Number(hpRec.pet_id)});
        if (slot >= 0 && slot !== state.active[sIdx]) {
          clearSwitchedOutState(state.teams[sIdx][state.active[sIdx]]);
          state.active[sIdx] = slot;
          state.fighters[sIdx] = state.teams[sIdx][slot];
        }
      }
      const curSlot = state.active[sIdx];
      const f = state.teams[sIdx][curSlot];
      const snap = turnRec.state?.[sName] || hpRec;
      const rawPetList = sIdx === 0 ? pPets : ePets;
      applyPetSnapshot(f, snap, rawPetList[curSlot], ctx.monsterById, {revealAllMoves: sIdx === sideIdx || obsMode !== 'live', state, side: sIdx});
      if (snap?.bench_hp) {
        applyBenchHpList(state.teams[sIdx], snap.bench_hp, liveView, sIdx === foeIdx);
      } else {
        const chAct = (turnRec.actions || []).find(a => a.side === sName && Array.isArray(a.changehps) && a.changehps.length);
        if (chAct) applyBenchHpList(state.teams[sIdx], chAct.changehps, liveView, sIdx === foeIdx);
      }
      if (f) {
        f.turnsOnField = (f.turnsOnField ?? 0) + 1;
        state.fighters[sIdx] = f;
        if (sIdx === foeIdx) {
          liveView.revealed[curSlot] = true;
          liveView.lastSeenHp[curSlot] = f.hp;
          liveView.lastSeenMaxHp[curSlot] = f.maxHp;
        }
      }
    }

    state.round = Number(turnRec.turn ?? ti + 1);
    if (replaySim) {
      const obsInput = buildObservedTurnInput(turnRec, state, activeBefore, hpBefore, ctx);
      if (onTurnAudit) {
        onTurnAudit({turnRec, replaySim, liveState: state, obsInput, activeBefore, hpBefore, ctx});
      }
      replayObservedTurn(replaySim, obsInput, ctx.data);
      syncReplayStateToLiveState(replaySim, state);
    }
    updateTurnMemory(liveView, turnRec, state.teams, activeBefore, ctx, side);
  }

  return {
    battle_id: battle.battle_id ?? 0,
    team_size: K,
    obs_mode: obsMode,
    side,
    result: battle.result ?? null,
    steps,
  };
}

function summarizeResistance(res) {
  if (!res || !res.enabled) return {enabled: false, hurt: '', ctl: []};
  const crit = res.crit?.pct ?? 0;
  const reg = res.regular?.pct ?? 0;
  const pct = res.percent?.pct ?? 0;
  const all = res.resist_all ?? 0;
  const hurt = `暴${crit}/固${reg}/粉${pct}%` + (all ? ` 全+${all}%` : '');
  const ctl = (res.ctl || [])
    .filter(c => c && c.idx != null && (c.name || Number(c.pct ?? 0) > 0))
    .map(c => `${c.name}${c.pct}%`);
  return {enabled: true, hurt, ctl};
}

function summarizeFighterUi(f, rawPet, latestSnap, suitName, revealFull) {
  if (!f) return null;
  const stPairs = [];
  const ST_ZH = {atk: '攻', def: '防', spAtk: '特攻', spDef: '特防', spd: '速', acc: '命'};
  for (const [k, label] of Object.entries(ST_ZH)) {
    const v = Number(f.stages?.[k] ?? 0);
    if (v) stPairs.push(`${label}${v > 0 ? '+' : ''}${v}`);
  }
  const stSrc = latestSnap?.statuses || [];
  const sgSrc = latestSnap?.signs || [];
  return {
    pet_id: f.monsterId,
    name: f.name,
    hp: f.hp,
    max_hp: f.maxHp,
    shield: f.shield ?? 0,
    barrier: f.barrier ?? 0,
    stages: stPairs,
    statuses: stSrc.map(s => `${s.name}(${s.turns})`),
    signs: sgSrc.map(s => {
      let tag = s.name || `印记${s.id}`;
      if (s.lv) tag += `·${s.lv}`;
      else if (s.rounds) tag += `(${s.rounds}T)`;
      else if (s.sp_value) tag += `(${s.sp_value})`;
      return tag;
    }),
    suit: suitName || '',
    resistance: revealFull ? summarizeResistance(rawPet?.resistance) : {enabled: false, hurt: '', ctl: []},
  };
}

/**
 * Translate a live BattleTracker snapshot (`battle` + `battle._live`) into the single
 * current decision-point observation and rich HUD summary.
 */
export function translateLiveSnapshot(battle, ctx, {side = 'player', obsMode = 'live'} = {}) {
  const sideIdx = side === 'enemy' ? 1 : 0;
  const foeIdx = 1 - sideIdx;
  const pInfo = battle?.players?.player || {};
  const eInfo = battle?.players?.enemy || {};
  const pPets = pInfo.pets || [];
  const ePets = eInfo.pets || [];
  const K = Math.max(1, pPets.length, ePets.length);

  const pSuit = toSuitId(pInfo);
  const eSuit = toSuitId(eInfo);

  const teams = [
    pPets.map(p => makeFighter(p, pSuit, {data: ctx.data, monsterById: ctx.monsterById, revealed: true, forceFullHp: true})),
    ePets.map(p => makeFighter(p, eSuit, {data: ctx.data, monsterById: ctx.monsterById, revealed: false, forceFullHp: true})),
  ];

  const beginEv = (battle.events || []).find(ev => ev.type === 'battle_begin');
  let act0 = beginEv ? findPetSlot(teams[0], {petId: Number(beginEv.player_pet ?? 0)}) : 0;
  let act1 = beginEv ? findPetSlot(teams[1], {petId: Number(beginEv.enemy_pet ?? 0)}) : 0;
  if (act0 < 0) act0 = 0;
  if (act1 < 0) act1 = 0;
  const active = [act0, act1];

  const hasStarted = Boolean(beginEv) || (battle.turns?.length ?? 0) > 0;
  if (hasStarted && pPets[act0]) {
    applyPetSnapshot(teams[0][act0], null, pPets[act0], ctx.monsterById, {revealAllMoves: sideIdx === 0 || obsMode !== 'live'});
  }
  if (hasStarted && ePets[act1]) {
    applyPetSnapshot(teams[1][act1], null, ePets[act1], ctx.monsterById, {revealAllMoves: sideIdx === 1 || obsMode !== 'live'});
  }

  const liveView = {
    K,
    revealed: new Array(teams[foeIdx].length).fill(obsMode !== 'live'),
    lastSeenHp: teams[foeIdx].map(f => f.maxHp),
    lastSeenMaxHp: teams[foeIdx].map(f => f.maxHp),
    revealedMoves: Array.from({length: teams[foeIdx].length}, () => new Set()),
    selfCastCounts: new Array(teams[sideIdx].length).fill(0),
    foeCastCounts: new Array(teams[foeIdx].length).fill(0),
    speedRel: new Map(),
    history: [],
    lastTurn: {
      hasPrev: 0, selfWentFirst: 0, equalPrioRace: 0,
      foePhys: 0, foeSpec: 0, foeStatus: 0, foeSwitchOrItem: 0,
      foeMovePrio: 0, foeDmgDealtRatio: 0, selfDmgDealtRatio: 0,
      selfSwitched: 0, foeSwitched: 0,
    },
  };
  if (hasStarted) liveView.revealed[active[foeIdx]] = true;

  const inferredChallenger = inferObservedChallenger(battle, ctx.moveById);
  const state = {
    round: 0,
    maxRounds: K > 1 ? 50 : 10,
    challenger: inferredChallenger.challenger,
    challengerKnown: inferredChallenger.challengerKnown,
    phase: 'battle',
    pendingSwitch: [false, false],
    teams,
    active,
    fighters: [teams[0][active[0]], teams[1][active[1]]],
    sideState: [{}, {}],
    result: battle.result ?? null,
  };

  // Replay completed turns chronologically so `liveView` matches `obs_mode`.
  // Use incremental per-battle Observed Replay cache (`simulator/engine.mjs` single source of truth).
  const turns = battle.turns || [];
  let replaySim = null;
  let replayStartTi = 0;
  let replayCacheKey = null;
  let replayTurnSigs = null;
  if (hasStarted && state.teams[0].length && state.teams[1].length) {
    ctx._observedReplayCache ??= new Map();
    replayCacheKey = makeReplayBattleKey(battle, side, obsMode, state.teams, state.active);
    replayTurnSigs = turns.map(makeReplayTurnSig);
    const cached = ctx._observedReplayCache.get(replayCacheKey);
    let canReuse = Boolean(cached && cached.sim && cached.replayedTurns <= turns.length);
    if (canReuse) {
      for (let i = 0; i < cached.replayedTurns; i++) {
        if (cached.turnSigs[i] !== replayTurnSigs[i]) {
          canReuse = false;
          break;
        }
      }
    }
    if (canReuse) {
      replaySim = cached.sim;
      replayStartTi = cached.replayedTurns;
    } else {
      replaySim = createObservedReplaySim(state, sideIdx, ctx);
      replayStartTi = 0;
    }
  }

  for (let ti = 0; ti < turns.length; ti++) {
    const turnRec = turns[ti];
    state.round = Number(turnRec.turn ?? ti + 1);
    const activeBefore = [...state.active];
    const hpBefore = [state.fighters[0]?.hp ?? 0, state.fighters[1]?.hp ?? 0];
    const stagesBefore = [
      {...(state.fighters[0]?.stages || {})},
      {...(state.fighters[1]?.stages || {})},
    ];
    for (const a of turnRec.actions || []) {
      if (a.action_type === 'switch') {
        const sIdx = a.side === 'enemy' ? 1 : 0;
        const slot = findPetSlot(state.teams[sIdx], {
          catchTime: Number(a.to_catch_time ?? 0),
          petId: Number(a.to_pet_id ?? 0),
        });
        if (slot >= 0) {
          const didSwitch = slot !== state.active[sIdx];
          if (didSwitch) {
            clearSwitchedOutState(state.teams[sIdx][state.active[sIdx]]);
            state.active[sIdx] = slot;
            state.fighters[sIdx] = state.teams[sIdx][slot];
          }
          if (a.hp != null) state.teams[sIdx][slot].hp = Number(a.hp);
          if (a.max_hp) state.teams[sIdx][slot].maxHp = Number(a.max_hp);
          hpBefore[sIdx] = state.teams[sIdx][slot].hp;
          stagesBefore[sIdx] = {...(state.teams[sIdx][slot].stages || {})};
          const rawList = sIdx === 0 ? pPets : ePets;
          if (validSkills(a.skills).length) {
            syncMovesFromServer(state.teams[sIdx][slot], a.skills, ctx.monsterById, {revealAllMoves: sIdx === sideIdx || obsMode !== 'live'});
          }
          applyPetSnapshot(state.teams[sIdx][slot], null, rawList[slot], ctx.monsterById, {revealAllMoves: sIdx === sideIdx || obsMode !== 'live'});
          if (sIdx === foeIdx) {
            liveView.revealed[slot] = true;
            liveView.lastSeenHp[slot] = state.teams[sIdx][slot].hp;
            liveView.lastSeenMaxHp[slot] = state.teams[sIdx][slot].maxHp;
          }
        }
      } else if (a.action_type === 'skill') {
        const sIdx = a.side === 'enemy' ? 1 : 0;
        const f = state.teams[sIdx][state.active[sIdx]];
        const sid = Number(a.skill_id ?? 0);
        if (f && sid) {
          const mv = f.moves.find(m => m.id === sid);
          if (mv && mv.pp > 0) mv.pp = Math.max(0, mv.pp - 1);
          if (sIdx === foeIdx && !f.moves.some(m => m.id === sid)) {
            const mon = ctx.monsterById.get(f.monsterId);
            const isFifth = mon ? new Set(skillPools(mon).fifth).has(sid) : false;
            f.moves.push({id: sid, pp: 5, fifth: isFifth});
          }
        }
      }
    }
    for (const sName of ['player', 'enemy']) {
      const sIdx = sName === 'enemy' ? 1 : 0;
      const hpRec = turnRec.hp?.[sName];
      if (hpRec?.pet_id) {
        const slot = findPetSlot(state.teams[sIdx], {petId: Number(hpRec.pet_id)});
        if (slot >= 0 && slot !== state.active[sIdx]) {
          clearSwitchedOutState(state.teams[sIdx][state.active[sIdx]]);
          state.active[sIdx] = slot;
          state.fighters[sIdx] = state.teams[sIdx][slot];
        }
      }
      const curSlot = state.active[sIdx];
      const f = state.teams[sIdx][curSlot];
      const snap = turnRec.state?.[sName] || hpRec;
      const rawList = sIdx === 0 ? pPets : ePets;
      applyPetSnapshot(f, snap, rawList[curSlot], ctx.monsterById, {revealAllMoves: sIdx === sideIdx || obsMode !== 'live', state, side: sIdx});
      if (snap?.bench_hp) {
        applyBenchHpList(state.teams[sIdx], snap.bench_hp, liveView, sIdx === foeIdx);
      } else {
        const chAct = (turnRec.actions || []).find(a => a.side === sName && Array.isArray(a.changehps) && a.changehps.length);
        if (chAct) applyBenchHpList(state.teams[sIdx], chAct.changehps, liveView, sIdx === foeIdx);
      }
      if (f) {
        f.turnsOnField = (f.turnsOnField ?? 0) + 1;
        state.fighters[sIdx] = f;
        if (sIdx === foeIdx) {
          liveView.revealed[curSlot] = true;
          liveView.lastSeenHp[curSlot] = f.hp;
          liveView.lastSeenMaxHp[curSlot] = f.maxHp;
        }
      }
    }
    if (replaySim && ti >= replayStartTi) {
      replayObservedTurn(replaySim, buildObservedTurnInput(turnRec, state, activeBefore, hpBefore, ctx), ctx.data);
    }
    updateTurnMemory(liveView, turnRec, state.teams, activeBefore, ctx, side);
  }
  if (replaySim && replayCacheKey) {
    ctx._observedReplayCache.set(replayCacheKey, {
      sim: replaySim,
      replayedTurns: turns.length,
      turnSigs: replayTurnSigs,
    });
    if (ctx._observedReplayCache.size > 16) {
      const oldestKey = ctx._observedReplayCache.keys().next().value;
      ctx._observedReplayCache.delete(oldestKey);
    }
  }

  // Apply live mid-turn updates (ONLY when trigger is switch/item before next 2505 settles!)
  let effectiveReplaySim = replaySim;
  let clonedForPending = false;
  const ensureMutablePendingSim = () => {
    if (!effectiveReplaySim) return null;
    if (!clonedForPending) {
      effectiveReplaySim = cloneBattleState(effectiveReplaySim);
      clonedForPending = true;
    }
    return effectiveReplaySim;
  };
  const liveMeta = battle._live || {};
  const trigger = liveMeta.trigger || (battle.result ? 'battle_end' : (hasStarted ? 'turn_end' : 'battle_start'));
  const pendingSwitches = liveMeta.pending_switches || [];
  const pendingItems = liveMeta.pending_items || [];
  let switchedSideInPending = new Set();

  if (trigger === 'switch' || trigger === 'item') {
    for (const sw of pendingSwitches) {
      const sIdx = sw.side === 'enemy' ? 1 : 0;
      const slot = findPetSlot(state.teams[sIdx], {
        catchTime: Number(sw.to_catch_time ?? 0),
        petId: Number(sw.to_pet_id ?? 0),
      });
      if (slot >= 0) {
        const didSwitch = slot !== state.active[sIdx];
        const prevHp = state.teams[sIdx][state.active[sIdx]]?.hp ?? 0;
        if (didSwitch) {
          clearSwitchedOutState(state.teams[sIdx][state.active[sIdx]]);
          state.active[sIdx] = slot;
          state.fighters[sIdx] = state.teams[sIdx][slot];
        }
        const fSw = state.teams[sIdx][slot];
        if (sw.hp != null) fSw.hp = Number(sw.hp);
        if (sw.max_hp) fSw.maxHp = Number(sw.max_hp);
        const rawList = sIdx === 0 ? pPets : ePets;
        if (validSkills(sw.skills).length) {
          syncMovesFromServer(fSw, sw.skills, ctx.monsterById, {revealAllMoves: sIdx === sideIdx || obsMode !== 'live', lockedSkills: sw.locked_skills});
        } else if ((sIdx === sideIdx || obsMode !== 'live') && Array.isArray(sw.locked_skills)) {
          applyServerLockedSkills(fSw, sw.locked_skills);
        }
        applyPetSnapshot(fSw, null, rawList[slot], ctx.monsterById, {revealAllMoves: sIdx === sideIdx || obsMode !== 'live'});
        if (didSwitch) {
          const pSim = ensureMutablePendingSim();
          if (pSim) replayObservedSwitch(pSim, sIdx, slot, {forced: prevHp <= 0, hp: fSw.hp, maxHp: fSw.maxHp});
        }
        if (sIdx === foeIdx && hasStarted) {
          liveView.revealed[slot] = true;
          liveView.lastSeenHp[slot] = fSw.hp;
          liveView.lastSeenMaxHp[slot] = fSw.maxHp;
        }
        switchedSideInPending.add(sIdx);
      }
    }
    for (const it of pendingItems) {
      const sIdx = it.side === 'enemy' ? 1 : 0;
      const fIt = state.teams[sIdx][state.active[sIdx]];
      if (fIt && it.hp != null) fIt.hp = Number(it.hp);
    }
    // Fallback if caller passed trigger='switch'/'item' without pending_switches array
    if (!pendingSwitches.length && trigger === 'switch') {
      for (const sName of ['player', 'enemy']) {
        const sIdx = sName === 'enemy' ? 1 : 0;
        const pl = sIdx === 0 ? pInfo : eInfo;
        const rawList = sIdx === 0 ? pPets : ePets;
        const slot = findPetSlot(state.teams[sIdx], {
          catchTime: Number(pl.active_catch_time ?? 0),
          petId: Number(pl.active_pet_id ?? 0),
        });
        if (slot >= 0 && slot !== state.active[sIdx]) {
          const prevHp = state.teams[sIdx][state.active[sIdx]]?.hp ?? 0;
          clearSwitchedOutState(state.teams[sIdx][state.active[sIdx]]);
          state.active[sIdx] = slot;
          state.fighters[sIdx] = state.teams[sIdx][slot];
          const fSw = state.teams[sIdx][slot];
          if (rawList[slot]?.hp != null) fSw.hp = Number(rawList[slot].hp);
          if (validSkills(rawList[slot]?.skills).length) {
            syncMovesFromServer(fSw, rawList[slot].skills, ctx.monsterById, {revealAllMoves: sIdx === sideIdx || obsMode !== 'live'});
          }
          applyPetSnapshot(fSw, null, rawList[slot], ctx.monsterById, {revealAllMoves: sIdx === sideIdx || obsMode !== 'live'});
          const pSim = ensureMutablePendingSim();
          if (pSim) replayObservedSwitch(pSim, sIdx, slot, {forced: prevHp <= 0, hp: fSw.hp, maxHp: fSw.maxHp});
          if (sIdx === foeIdx && hasStarted) {
            liveView.revealed[slot] = true;
            liveView.lastSeenHp[slot] = fSw.hp;
            liveView.lastSeenMaxHp[slot] = fSw.maxHp;
          }
        }
      }
    }
  }

  if (effectiveReplaySim) {
    syncReplayStateToLiveState(effectiveReplaySim, state);
  }

  const selfF = state.teams[sideIdx][state.active[sideIdx]];
  const foeF = state.teams[foeIdx][state.active[foeIdx]];
  const selfAllDead = state.teams[sideIdx].length > 0 && state.teams[sideIdx].every(m => !m || m.hp <= 0);
  const foeAllDead = state.teams[foeIdx].length > 0 && state.teams[foeIdx].every(m => !m || m.hp <= 0);
  const effectivelyOver = Boolean(battle.result) || selfAllDead || foeAllDead;

  // Detect forced ejection (`req_switch_pet != 0` in 2505) before client auto-sends 2407.
  const sideName = sideIdx === 0 ? 'player' : 'enemy';
  const selfTeamForReq = state.teams[sideIdx];
  let selfReqSwitchCt = Number(liveMeta.pending_req_switch?.[sideName] ?? 0);
  if (!selfReqSwitchCt && trigger === 'turn_end' && !switchedSideInPending.has(sideIdx) && turns.length > 0) {
    const lastActs = turns[turns.length - 1]?.actions || [];
    for (const a of lastActs) {
      const rct = Number(a?.req_switch_pet ?? 0);
      if (rct > 0 && findPetSlot(selfTeamForReq, {catchTime: rct}) >= 0) {
        selfReqSwitchCt = rct;
      }
    }
  }
  let reqSwitchPet = null;
  if (selfReqSwitchCt > 0 && !switchedSideInPending.has(sideIdx) && selfF && selfF.hp > 0 && !effectivelyOver) {
    const reqSlot = findPetSlot(selfTeamForReq, {catchTime: selfReqSwitchCt});
    const reqMon = reqSlot >= 0 ? selfTeamForReq[reqSlot] : null;
    const reqRawList = sideIdx === 0 ? pPets : ePets;
    const reqRaw = reqSlot >= 0 ? reqRawList[reqSlot] : null;
    const activeRawCt = Number((sideIdx === 0 ? pPets : ePets)[state.active[sideIdx]]?.catch_time ?? 0);
    if ((reqSlot >= 0 && reqSlot !== state.active[sideIdx] && reqMon && reqMon.hp > 0) || (reqSlot < 0 && selfReqSwitchCt !== activeRawCt)) {
      reqSwitchPet = {
        catch_time: selfReqSwitchCt,
        slot: reqSlot,
        pet_id: reqMon?.monsterId ?? Number(reqRaw?.pet_id ?? 0),
        name: reqMon?.name || reqRaw?.name || (reqMon ? `#${reqMon.monsterId}` : `#${selfReqSwitchCt}`),
      };
    }
  }

  if (selfF && selfF.hp <= 0 && !effectivelyOver) {
    state.phase = 'switch';
    state.pendingSwitch[sideIdx] = true;
  } else {
    state.phase = 'battle';
    state.pendingSwitch[sideIdx] = false;
  }

  const nextRound = battle.result ? turns.length : turns.length + 1;
  state.round = Math.max(0, nextRound - 1);

  const encCtx = {
    data: ctx.data,
    monsterVocab: ctx.monsterVocab,
    moveVocab: ctx.moveVocab,
    moveById: ctx.moveById,
    monsterById: ctx.monsterById,
    publicMoveIdsByMonster: ctx.publicMoveIdsByMonster,
    teamSize: K,
    obsMode,
  };

  const f = state.teams[sideIdx][state.active[sideIdx]];
  const reg = f ? f.moves.filter(m => !m.fifth) : [];
  const fifth = f ? f.moves.find(m => m.fifth) : null;
  const labels = [];
  const actionMeta = [];
  for (let i = 0; i < 4; i++) {
    const m = reg[i];
    labels.push(m ? `${ctx.moveById.get(m.id)?.Name ?? m.id} (PP:${m.pp})` : '-');
    actionMeta.push(m ? {kind: 'skill', skill_slot: i, skill_id: m.id, pp: m.pp} : {kind: 'skill', skill_slot: i, skill_id: 0, pp: 0});
  }
  labels.push(fifth ? `第五:${ctx.moveById.get(fifth.id)?.Name ?? fifth.id} (PP:${fifth.pp})` : '-');
  actionMeta.push(fifth ? {kind: 'skill', skill_slot: 4, fifth: true, skill_id: fifth.id, pp: fifth.pp} : {kind: 'skill', skill_slot: 4, fifth: true, skill_id: 0, pp: 0});
  labels.push('体力药 (+250HP)', '活力药 (+20PP)');
  actionMeta.push({kind: 'item', item: 'hp', expected_heal: 250});
  actionMeta.push({kind: 'item', item: 'pp', expected_pp: 20});
  for (let k = 0; k < K; k++) {
    const tm = state.teams[sideIdx][k];
    labels.push(tm ? `切:${tm.name} (${tm.hp}/${tm.maxHp})` : '-');
    actionMeta.push(tm ? {kind: 'switch', slot: k, pet_id: tm.monsterId, catch_time: tm.catchTime, name: tm.name} : {kind: 'switch', slot: k, pet_id: 0, catch_time: 0, name: ''});
  }

  const canEncode = hasStarted && Boolean(selfF) && Boolean(foeF);
  const obs = canEncode ? encodeObservation(state, sideIdx, encCtx, obsMode === 'live' ? liveView : null) : null;
  const selfRaw = (sideIdx === 0 ? pPets : ePets)[state.active[sideIdx]];
  const foeRaw = (foeIdx === 0 ? pPets : ePets)[state.active[foeIdx]];

  const selfRosterSlots = state.teams[sideIdx].map((sf, idx) => ({
    slot: idx,
    active: idx === state.active[sideIdx],
    alive: sf.hp > 0,
    pet_id: sf.monsterId,
    catch_time: sf.catchTime,
    name: sf.name,
    hp: sf.hp,
    max_hp: sf.maxHp,
  }));

  const enemyRosterSlots = state.teams[foeIdx].map((ef, idx) => {
    const rev = Boolean(liveView.revealed[idx]);
    return {
      slot: idx,
      revealed: rev,
      active: idx === state.active[foeIdx],
      alive: ef.hp > 0,
      name: rev ? ef.name : '?',
      hp: rev ? liveView.lastSeenHp[idx] : 1,
      max_hp: rev ? liveView.lastSeenMaxHp[idx] : 1,
    };
  });

  const lastTurnState = turns.length ? turns[turns.length - 1].state : null;
  const selfSnapUi = switchedSideInPending.has(sideIdx) ? null : lastTurnState?.[side === 'enemy' ? 'enemy' : 'player'];
  const foeSnapUi = switchedSideInPending.has(foeIdx) ? null : lastTurnState?.[side === 'enemy' ? 'player' : 'enemy'];

  const res = {
    battle_id: battle.battle_id ?? 0,
    team_size: K,
    obs_mode: obsMode,
    trigger,
    round: nextRound,
    phase: effectivelyOver ? 'over' : (!canEncode ? 'ready' : (reqSwitchPet ? 'ejection' : state.phase)),
    req_switch_pet: reqSwitchPet,
    result: battle.result ?? null,
    obs,
    labels,
    action_meta: actionMeta,
    ui: {
      self_active: summarizeFighterUi(selfF, selfRaw, selfSnapUi, (sideIdx === 0 ? pInfo : eInfo)?.suit?.name, true),
      self_active_slot: state.active[sideIdx],
      self_slots: selfRosterSlots,
      enemy_active: hasStarted ? summarizeFighterUi(foeF, foeRaw, foeSnapUi, (foeIdx === 0 ? pInfo : eInfo)?.suit?.name, true) : null,
      enemy_slots: enemyRosterSlots,
      self_in_vocab: selfF ? ctx.monsterVocab.has(selfF.monsterId) : false,
      enemy_in_vocab: (foeF && hasStarted) ? ctx.monsterVocab.has(foeF.monsterId) : false,
      self_sim_ready: selfF ? ctx.rosterById.has(selfF.monsterId) : false,
      enemy_sim_ready: (foeF && hasStarted) ? ctx.rosterById.has(foeF.monsterId) : false,
    },
  };
  ctx._lastLive = canEncode && !effectivelyOver ? {
    state,
    liveView,
    sideIdx,
    foeIdx,
    K,
    obsMode,
    encCtx,
    battleId: res.battle_id,
    round: res.round,
    phase: res.phase,
    trigger,
  } : null;
  return res;
}

function buildSimFighterConfig(liveF, isSelf, ctx) {
  const rawId = Number(liveF?.monsterId ?? 0);
  const rawMon = ctx.monsterById.get(rawId);
  const rawPools = rawMon ? skillPools(rawMon) : null;
  const playable = isPlayableMonsterId(rawId) && Boolean(rawMon) && (rawPools?.regular?.length ?? 0) >= 4;
  const monId = playable ? rawId : (ctx.roster?.[0]?.monsterId ?? 1);
  const mon = ctx.monsterById.get(monId);
  const entry = playable ? (ctx.rosterById?.get(monId) ?? null) : null;

  // Build exactly 4 distinct regular moves (+ optional 5th move) accepted by createBattle()
  const pools = mon ? skillPools(mon) : {regular: [], fifth: []};
  const regularSet = new Set(pools.regular);
  const fifthSet = new Set(pools.fifth);
  const regIds = [];
  let fifthId = null;
  let stoneCount = 0;

  const pushMoveId = id => {
    const mid = Number(id);
    if (!mid) return;
    if (fifthSet.has(mid)) {
      if (fifthId == null && ctx.moveById.has(mid)) fifthId = mid;
      return;
    }
    if (isMoveStoneMoveId(mid)) {
      if (stoneCount < 1 && getMoveById(ctx.data, mid) && !regIds.includes(mid) && regIds.length < 4) {
        regIds.push(mid);
        stoneCount++;
      }
      return;
    }
    if (regularSet.has(mid) && ctx.moveById.has(mid) && !regIds.includes(mid) && regIds.length < 4) {
      regIds.push(mid);
    }
  };

  // Start with live/revealed moves in exact order to preserve move-slot alignment
  if (playable) {
    for (const m of liveF?.moves || []) pushMoveId(m.id);
  }
  // Fill missing slots (unrevealed enemy moves or incomplete bench snapshots) from canonical roster, then pool
  if (entry?.moveIds) {
    for (const id of entry.moveIds) {
      if (regIds.length >= 4 && (isSelf || fifthId != null)) break;
      if (isSelf && fifthSet.has(Number(id))) continue;
      pushMoveId(id);
    }
  }
  if (regIds.length < 4) {
    for (let i = pools.regular.length - 1; i >= 0 && regIds.length < 4; i--) {
      pushMoveId(pools.regular[i]);
    }
  }
  if (fifthId == null && pools.fifth.length > 0 && !isSelf) {
    pushMoveId(pools.fifth[pools.fifth.length - 1]);
  }
  const moveIds = fifthId != null ? [...regIds, fifthId] : regIds;

  const cfg = {
    monsterId: monId,
    level: Number(liveF?.level || 100),
    moveIds,
    stats: {
      hp: Math.max(1, Number(liveF?.maxHp || 1000)),
      atk: Math.max(1, Number(liveF?.stats?.atk || 380)),
      def: Math.max(1, Number(liveF?.stats?.def || 320)),
      spAtk: Math.max(1, Number(liveF?.stats?.spAtk || 380)),
      spDef: Math.max(1, Number(liveF?.stats?.spDef || 320)),
      spd: Math.max(1, Number(liveF?.stats?.spd || 340)),
    },
  };
  if (entry?.config?.soul) {
    cfg.soul = {...entry.config.soul};
  } else if (entry?.soulId) {
    cfg.soul = {id: entry.soulId, mode: entry.soulMode || 'complete'};
  }
  if (entry?.isAdv != null) {
    cfg.isAdv = entry.isAdv;
  }
  if (liveF?.equipment?.suit?.id) {
    cfg.equipment = {suit: liveF.equipment.suit.id};
  }
  if (liveF?.resistance) {
    cfg.resistance = liveF.resistance;
  }
  return cfg;
}

export function hydrateSimState(live, ctx, seed) {
  const {state: liveState, sideIdx} = live;
  const teamCfgs = [
    liveState.teams[0].map(f => buildSimFighterConfig(f, sideIdx === 0, ctx)),
    liveState.teams[1].map(f => buildSimFighterConfig(f, sideIdx === 1, ctx)),
  ];
  const sim = createBattle({
    teams: teamCfgs,
    seed: (seed >>> 0),
    mode: 'experimental',
    maxRounds: liveState.maxRounds || 50,
    challenger: liveState.challenger ?? 0,
    skipLimitations: true,
  }, ctx.data);
  sim.challengerKnown = liveState.challengerKnown;

  const isFreshOpening = (liveState.round ?? 0) === 0 && (liveState.active?.[0] ?? 0) === 0 && (liveState.active?.[1] ?? 0) === 0;
  for (let s = 0; s < 2; s++) {
    for (let i = 0; i < liveState.teams[s].length; i++) {
      const lf = liveState.teams[s][i];
      const sf = sim.teams[s][i];
      if (!lf || !sf) continue;
      if (!isFreshOpening) {
        // Clear stale slot-0 entry effects/statuses produced by createBattle() after turn 0 or switch.
        sf.effects = [];
        sf.statuses = [];
      }
      sf.maxHp = Math.max(1, Number(lf.maxHp || sf.maxHp));
      sf.hp = Math.max(0, Math.min(sf.maxHp, Number(lf.hp ?? sf.maxHp)));
      if (lf.type) {
        if (sf.type && Number(lf.type) !== Number(sf.type)) sf.baseType ??= sf.type;
        sf.type = Number(lf.type);
      }
      const lst = lf.stages || {};
      sf.stages = {
        atk: Number(lst.atk ?? sf.stages?.atk ?? 0),
        def: Number(lst.def ?? sf.stages?.def ?? 0),
        spAtk: Number(lst.spAtk ?? lst.sp_atk ?? sf.stages?.spAtk ?? 0),
        spDef: Number(lst.spDef ?? lst.sp_def ?? sf.stages?.spDef ?? 0),
        spd: Number(lst.spd ?? sf.stages?.spd ?? 0),
        accuracy: Number(lst.accuracy ?? lst.acc ?? sf.stages?.accuracy ?? 0),
      };
      sf.shield = Number(lf.shield ?? 0);
      sf.barrier = Number(lf.barrier ?? 0);
      sf.turnsOnField = Number(lf.turnsOnField ?? 0);
      if (Array.isArray(lf.statuses) && lf.statuses.length) {
        sf.statuses = lf.statuses.map(st => ({...st}));
      }
      if (Array.isArray(lf.effects) && lf.effects.length) {
        const base = (sf.effects || []).filter(
          existing => !lf.effects.some(ne => ne && existing && ne.id === existing.id && ne.spec?.op === existing.spec?.op),
        );
        sf.effects = [...base, ...lf.effects.map(ef => ({...ef}))];
      }
      if (lf._serverClearedTraitKeys && lf._serverClearedTraitKeys.size && sf.traitState) {
        for (const ck of lf._serverClearedTraitKeys) delete sf.traitState[ck];
      }
      if (lf.traitState && Object.keys(lf.traitState).length) {
        sf.traitState = {...(sf.traitState || {}), ...structuredClone(lf.traitState)};
      }
      if (s === sideIdx && Array.isArray(lf.moves) && lf.moves.length) {
        const liveById = new Map(lf.moves.map(m => [Number(m.id), m]));
        for (const sm of sf.moves || []) {
          const lm = liveById.get(Number(sm.id));
          if (lm) {
            sm.pp = Math.max(0, Number(lm.pp ?? 0));
            if (lm.locked) sm.locked = true;
            if (lm.maxPp === 0) sm.maxPp = 0;
            if (lm.freePp) sm.freePp = true;
          }
        }
      }
      if (lf.resistance) {
        sf.resistance = structuredClone(lf.resistance);
        if (lf.resistance.critPct != null) {
          sf.critResist = Number(lf.resistance.critPct);
        }
      }
    }
  }
  sim.active = [...liveState.active];
  sim.fighters = [sim.teams[0][sim.active[0]], sim.teams[1][sim.active[1]]];
  sim.phase = liveState.phase;
  sim.pendingSwitch = [...(liveState.pendingSwitch || [false, false])];
  if (Array.isArray(liveState.sideState)) {
    sim.sideState = structuredClone(liveState.sideState);
  }
  if (Array.isArray(liveState.qilingBanished)) {
    sim.qilingBanished = structuredClone(liveState.qilingBanished);
  }
  sim.round = liveState.round ?? 0;
  sim.result = null;
  return sim;
}

export function cloneLiveView(lv) {
  if (!lv) return null;
  return {
    K: lv.K,
    revealed: [...lv.revealed],
    lastSeenHp: [...lv.lastSeenHp],
    lastSeenMaxHp: [...lv.lastSeenMaxHp],
    revealedMoves: lv.revealedMoves.map(s => new Set(s)),
    selfCastCounts: [...lv.selfCastCounts],
    foeCastCounts: [...lv.foeCastCounts],
    speedRel: new Map(lv.speedRel),
    history: lv.history.map(h => ({...h})),
    lastTurn: lv.lastTurn ? {...lv.lastTurn} : null,
  };
}

function updateLiveViewAfterSim(lv, beforeSim, afterSim, sideIdx, foeIdx, myActIdx, oppActIdx) {
  if (!lv) return null;
  const nl = cloneLiveView(lv);
  const fSlot = afterSim.active[foeIdx];
  const foeAfter = afterSim.teams[foeIdx][fSlot];
  if (foeAfter) {
    nl.revealed[fSlot] = true;
    nl.lastSeenHp[fSlot] = foeAfter.hp;
    nl.lastSeenMaxHp[fSlot] = foeAfter.maxHp;
  }
  for (let k = 0; k < afterSim.teams[foeIdx].length; k++) {
    if (afterSim.teams[foeIdx][k].hp <= 0) nl.lastSeenHp[k] = 0;
  }
  const myBefore = beforeSim.fighters[sideIdx];
  const foeBefore = beforeSim.fighters[foeIdx];
  const myHpAfter = afterSim.teams[sideIdx][beforeSim.active[sideIdx]]?.hp ?? 0;
  const foeHpAfter = afterSim.teams[foeIdx][beforeSim.active[foeIdx]]?.hp ?? 0;
  const selfDmgRatio = Math.max(0, Math.min(1, (foeBefore.hp - foeHpAfter) / Math.max(1, foeBefore.maxHp)));
  const foeDmgRatio = Math.max(0, Math.min(1, (myBefore.hp - myHpAfter) / Math.max(1, myBefore.maxHp)));
  nl.history.unshift({
    valid: 1,
    mySlot: beforeSim.active[sideIdx],
    foeSlot: beforeSim.active[foeIdx],
    myPetId: Number(myBefore.monsterId ?? 0),
    foePetId: Number(foeBefore.monsterId ?? 0),
    myActKind: myActIdx < 5 ? 0 : (myActIdx >= 7 ? 1 : 2),
    foeActKind: oppActIdx < 5 ? 0 : (oppActIdx >= 7 ? 1 : 2),
    myMoveId: myActIdx < 5 ? Number(myBefore.moves?.[myActIdx]?.id ?? 0) : 0,
    foeMoveId: oppActIdx < 5 ? Number(foeBefore.moves?.[oppActIdx]?.id ?? 0) : 0,
    selfWentFirst: 0,
    equalPrioRace: 0,
    selfDmgRatio,
    foeDmgRatio,
    selfDied: myHpAfter <= 0 ? 1 : 0,
    foeDied: foeHpAfter <= 0 ? 1 : 0,
  });
  if (nl.history.length > HISTORY_LEN) nl.history.length = HISTORY_LEN;
  return nl;
}

/**
 * 1-ply simulator lookahead rollout for OOV turns where at least one active monster is
 * missing from the RL checkpoint vocabulary yet implemented in the local simulator.
 */
export function simulate1PlyLive(req, ctx) {
  let live = ctx._lastLive;
  if (req.battle && (!live || live.battleId !== (req.battle.battle_id ?? 0))) {
    translateLiveSnapshot(req.battle, ctx, {side: req.side || 'player', obsMode: req.obs_mode || 'live'});
    live = ctx._lastLive;
  }
  if (!live || live.phase === 'over' || live.phase === 'ready') {
    return {phase: live?.phase ?? 'ready', opp_actions: [], rollouts: []};
  }
  const {sideIdx, foeIdx, encCtx, obsMode, liveView} = live;
  const candActions = Array.isArray(req.candidate_actions) ? req.candidate_actions.map(Number) : [];
  const seedsPerPair = Math.max(1, Math.min(4, Number(req.seeds_per_pair ?? 2)));
  const baseSeed = ((live.battleId * 131 + live.round * 977 + 20261210) >>> 0) || 1;

  // Hydrate once to inspect opponent legal move indices
  const probeSim = hydrateSimState(live, ctx, baseSeed);
  const foeF = probeSim.fighters[foeIdx];
  const oppActions = [];
  if (foeF && foeF.hp > 0) {
    const reg = (foeF.moves || []).filter(m => !m.fifth);
    for (let i = 0; i < Math.min(4, reg.length); i++) {
      if ((reg[i].pp ?? 1) > 0) oppActions.push(i);
    }
    const fifth = (foeF.moves || []).find(m => m.fifth);
    if (fifth && (fifth.pp ?? 1) > 0) oppActions.push(4);
  }
  if (oppActions.length === 0) oppActions.push(0);

  const rollouts = [];
  const mySideName = sideIdx === 0 ? 'A' : 'B';
  const oppSideName = sideIdx === 0 ? 'B' : 'A';

  for (const myActIdx of candActions) {
    if (live.phase === 'switch') {
      // Forced switch: first bring teammate in (triggers entry souls), then probe 1 turn against opponent attacks
      for (let si = 0; si < seedsPerPair; si++) {
        const seed = (baseSeed + myActIdx * 31 + si * 7919) >>> 0;
        try {
          const sim0 = hydrateSimState(live, ctx, seed);
          const swAct = actionIndexToEngine(sim0, sideIdx, myActIdx);
          const pairSw = sideIdx === 0 ? [swAct, null] : [null, swAct];
          const afterSw = stepBattle(sim0, pairSw, ctx.data, undefined, {silent: true});
          if (afterSw.result || afterSw.phase !== 'battle') {
            const nl = updateLiveViewAfterSim(liveView, sim0, afterSw, sideIdx, foeIdx, myActIdx, -1);
            const nextObs = afterSw.result ? null : encodeObservation(afterSw, sideIdx, encCtx, obsMode === 'live' ? nl : null);
            rollouts.push({
              action: myActIdx,
              opp_action: -1,
              seed_idx: si,
              terminal: Boolean(afterSw.result),
              winner: afterSw.result === mySideName ? 'self' : (afterSw.result === oppSideName ? 'enemy' : (afterSw.result ? 'draw' : null)),
              self_ko: afterSw.fighters[sideIdx].hp <= 0,
              foe_ko: afterSw.fighters[foeIdx].hp <= 0,
              self_hp_frac: afterSw.fighters[sideIdx].hp / Math.max(1, afterSw.fighters[sideIdx].maxHp),
              foe_hp_frac: afterSw.fighters[foeIdx].hp / Math.max(1, afterSw.fighters[foeIdx].maxHp),
              self_zero_pp: (afterSw.fighters[sideIdx].moves || []).every(m => (m.pp ?? 0) <= 0),
              obs: nextObs,
            });
            continue;
          }
          // Pick our switched-in pet's highest-priority usable move as its default reply on the follow-up turn
          const inF = afterSw.fighters[sideIdx];
          let replyIdx = 0;
          let bestPrio = -99;
          const inReg = (inF.moves || []).filter(m => !m.fifth);
          for (let i = 0; i < Math.min(4, inReg.length); i++) {
            if ((inReg[i].pp ?? 0) > 0) {
              const pr = Number(ctx.moveById.get(inReg[i].id)?.Priority ?? 0);
              if (pr > bestPrio) { bestPrio = pr; replyIdx = i; }
            }
          }
          const inFifth = (inF.moves || []).find(m => m.fifth);
          if (bestPrio < -50 && inFifth && (inFifth.pp ?? 0) > 0) replyIdx = 4;
          if (bestPrio < -50 && !(inFifth && (inFifth.pp ?? 0) > 0)) replyIdx = 6; // 0-PP pet must drink PP or struggle

          for (const oppActIdx of oppActions) {
            try {
              const myReply = actionIndexToEngine(afterSw, sideIdx, replyIdx);
              const oppMove = actionIndexToEngine(afterSw, foeIdx, oppActIdx);
              const pair2 = sideIdx === 0 ? [myReply, oppMove] : [oppMove, myReply];
              const next = stepBattle(afterSw, pair2, ctx.data, undefined, {silent: true});
              const nl = updateLiveViewAfterSim(liveView, afterSw, next, sideIdx, foeIdx, replyIdx, oppActIdx);
              const nextObs = next.result ? null : encodeObservation(next, sideIdx, encCtx, obsMode === 'live' ? nl : null);
              const sf = next.teams[sideIdx][afterSw.active[sideIdx]];
              const ef = next.teams[foeIdx][afterSw.active[foeIdx]];
              rollouts.push({
                action: myActIdx,
                opp_action: oppActIdx,
                seed_idx: si,
                terminal: Boolean(next.result),
                winner: next.result === mySideName ? 'self' : (next.result === oppSideName ? 'enemy' : (next.result ? 'draw' : null)),
                self_ko: (sf?.hp ?? 0) <= 0,
                foe_ko: (ef?.hp ?? 0) <= 0,
                self_hp_frac: (sf?.hp ?? 0) / Math.max(1, sf?.maxHp ?? 1),
                foe_hp_frac: (ef?.hp ?? 0) / Math.max(1, ef?.maxHp ?? 1),
                self_zero_pp: (sf?.moves || []).every(m => (m.pp ?? 0) <= 0),
                obs: nextObs,
              });
            } catch {
              // skip invalid individual branch
            }
          }
        } catch {
          // skip invalid switch branch
        }
      }
      continue;
    }

    // Normal battle phase: simulate simultaneous 1-ply turn against each plausible opponent move
    for (const oppActIdx of oppActions) {
      for (let si = 0; si < seedsPerPair; si++) {
        const seed = (baseSeed + myActIdx * 131 + oppActIdx * 17 + si * 7919) >>> 0;
        try {
          const sim0 = hydrateSimState(live, ctx, seed);
          const myEng = actionIndexToEngine(sim0, sideIdx, myActIdx);
          const oppEng = actionIndexToEngine(sim0, foeIdx, oppActIdx);
          const pair = sideIdx === 0 ? [myEng, oppEng] : [oppEng, myEng];
          const next = stepBattle(sim0, pair, ctx.data, undefined, {silent: true});
          const nl = updateLiveViewAfterSim(liveView, sim0, next, sideIdx, foeIdx, myActIdx, oppActIdx);
          const nextObs = next.result ? null : encodeObservation(next, sideIdx, encCtx, obsMode === 'live' ? nl : null);
          const mySlotAfter = next.active[sideIdx];
          const sf = next.teams[sideIdx][mySlotAfter];
          const ef = next.teams[foeIdx][next.active[foeIdx]];
          const myAliveMoves = (sf?.moves || []).filter(m => (m.pp ?? 0) > 0).length;
          rollouts.push({
            action: myActIdx,
            opp_action: oppActIdx,
            seed_idx: si,
            terminal: Boolean(next.result),
            winner: next.result === mySideName ? 'self' : (next.result === oppSideName ? 'enemy' : (next.result ? 'draw' : null)),
            self_ko: (sf?.hp ?? 0) <= 0,
            foe_ko: (ef?.hp ?? 0) <= 0,
            self_hp_frac: (sf?.hp ?? 0) / Math.max(1, sf?.maxHp ?? 1),
            foe_hp_frac: (ef?.hp ?? 0) / Math.max(1, ef?.maxHp ?? 1),
            self_zero_pp: sf && sf.hp > 0 && (sf.moves?.length > 0) && myAliveMoves === 0,
            obs: nextObs,
          });
        } catch {
          // skip individual failed branch without breaking rerank
        }
      }
    }
  }

  return {
    phase: live.phase,
    opp_actions: oppActions,
    rollouts,
  };
}

// CLI / NDJSON stdio entry point when invoked directly
const isMain = process.argv[1] && (
  process.argv[1].endsWith('translate.mjs') || process.argv[1].endsWith('translate')
);
if (isMain) {
  const args = process.argv.slice(2);
  if (args.includes('--stdio')) {
    let defaultCtx = createTranslatorContext();
    const rl = readline.createInterface({input: process.stdin, crlfDelay: Infinity});
    rl.on('line', line => {
      const trimmed = line.trim();
      if (!trimmed) return;
      try {
        const req = JSON.parse(trimmed);
        if (req.cmd === 'ping') {
          process.stdout.write(JSON.stringify({ok: true}) + '\n');
          return;
        }
        if (req.cmd === 'set_vocab') {
          defaultCtx = createTranslatorContext({
            monsterVocabOverride: req.monster_vocab || null,
            moveVocabOverride: req.move_vocab || null,
          });
          process.stdout.write(JSON.stringify({ok: true}) + '\n');
          return;
        }
        if (req.cmd === 'encode_battle') {
          const ctx = (req.monster_vocab || req.move_vocab)
            ? createTranslatorContext({monsterVocabOverride: req.monster_vocab, moveVocabOverride: req.move_vocab})
            : defaultCtx;
          const res = translateBattleReplay(req.battle, ctx, {
            side: req.side || 'player',
            obsMode: req.obs_mode || 'live',
          });
          process.stdout.write(JSON.stringify({ok: true, ...res}) + '\n');
          return;
        }
        if (req.cmd === 'encode_live') {
          const ctx = (req.monster_vocab || req.move_vocab)
            ? createTranslatorContext({monsterVocabOverride: req.monster_vocab, moveVocabOverride: req.move_vocab})
            : defaultCtx;
          const res = translateLiveSnapshot(req.battle, ctx, {
            side: req.side || 'player',
            obsMode: req.obs_mode || 'live',
          });
          process.stdout.write(JSON.stringify({ok: true, ...res}) + '\n');
          return;
        }
        if (req.cmd === 'simulate_1ply') {
          const res = simulate1PlyLive(req, defaultCtx);
          process.stdout.write(JSON.stringify({ok: true, ...res}) + '\n');
          return;
        }
        if (req.cmd === 'search_start') {
          let live = defaultCtx._lastLive;
          if (req.battle && (!live || live.battleId !== (req.battle.battle_id ?? 0))) {
            translateLiveSnapshot(req.battle, defaultCtx, {side: req.side || 'player', obsMode: req.obs_mode || 'live'});
            live = defaultCtx._lastLive;
          }
          if (!live || live.phase === 'over' || live.phase === 'ready') {
            process.stdout.write(JSON.stringify({
              ok: true,
              session_id: null,
              done: true,
              result: {applied: false, skipped_reason: live?.phase ?? 'ready'},
            }) + '\n');
            return;
          }
          if (!defaultCtx._searchSessions) defaultCtx._searchSessions = new Map();
          const sid = (defaultCtx._nextSearchId = (defaultCtx._nextSearchId || 0) + 1);
          const session = createSearchSession(live.state, live.liveView, live.sideIdx, defaultCtx, {
            ...(req.options || {}),
            obsMode: req.obs_mode || live.obsMode || 'live',
            encCtx: live.encCtx,
            stateIsHydrated: false,
            rootProbsSelf: req.root_probs_self ?? null,
            rootVal: req.root_val ?? null,
            seed: ((live.battleId * 131 + live.round * 977 + 20261212) >>> 0) || 1,
          });
          const stepOut = session.start();
          if (!stepOut.done) {
            defaultCtx._searchSessions.set(sid, session);
          }
          process.stdout.write(JSON.stringify({ok: true, session_id: stepOut.done ? null : sid, ...stepOut}) + '\n');
          return;
        }
        if (req.cmd === 'search_step') {
          const sid = req.session_id;
          const session = defaultCtx._searchSessions?.get(sid);
          if (!session) {
            process.stdout.write(JSON.stringify({ok: false, error: `unknown search session_id: ${sid}`}) + '\n');
            return;
          }
          const stepOut = session.advance({probs: req.probs || [], values: req.values || []});
          if (stepOut.done) {
            defaultCtx._searchSessions.delete(sid);
          }
          process.stdout.write(JSON.stringify({ok: true, session_id: stepOut.done ? null : sid, ...stepOut}) + '\n');
          return;
        }
        if (req.cmd === 'search_cancel') {
          if (req.session_id != null) defaultCtx._searchSessions?.delete(req.session_id);
          else defaultCtx._searchSessions?.clear();
          process.stdout.write(JSON.stringify({ok: true}) + '\n');
          return;
        }
        process.stdout.write(JSON.stringify({ok: false, error: `unknown cmd: ${req.cmd}`}) + '\n');
      } catch (err) {
        process.stdout.write(JSON.stringify({ok: false, error: err?.message || String(err)}) + '\n');
      }
    });
  } else {
    const bIdx = args.indexOf('--battle');
    if (bIdx < 0 || !args[bIdx + 1]) {
      console.error('Usage: node rl/translate.mjs --battle <battle.json> [--side player|enemy] [--obs-mode live|full]');
      process.exit(1);
    }
    const sideIdx = args.indexOf('--side');
    const obsIdx = args.indexOf('--obs-mode');
    const battle = JSON.parse(fs.readFileSync(args[bIdx + 1], 'utf8'));
    const ctx = createTranslatorContext();
    const res = translateBattleReplay(battle, ctx, {
      side: sideIdx >= 0 ? args[sideIdx + 1] : 'player',
      obsMode: obsIdx >= 0 ? args[obsIdx + 1] : 'live',
    });
    console.log(JSON.stringify({
      battle_id: res.battle_id,
      team_size: res.team_size,
      obs_mode: res.obs_mode,
      num_steps: res.steps.length,
      global_dim: res.steps[0]?.obs.global.length ?? 0,
      fighter_dim: res.steps[0]?.obs.fighters[0]?.length ?? 0,
      action_dim: res.steps[0]?.obs.actions[0]?.length ?? 0,
      sample_step0: res.steps[0] ? {
        round: res.steps[0].round,
        phase: res.steps[0].phase,
        labels: res.steps[0].labels,
        taken_action: res.steps[0].taken_action,
        taken_label: res.steps[0].taken_label,
        revealed_slots: res.steps[0].revealed_slots,
      } : null,
    }, null, 2));
  }
}
