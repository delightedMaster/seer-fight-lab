/**
 * Seer Server Protocol Translator (`rl/capture/protocol.mjs`).
 *
 * Pure protocol-level translation between live/recorded Seer client packets and
 * simulator fighter / side state structures:
 *   - Resistance panels (`translateResistance`)
 *   - Declarative server sign & status tables (`translateStatusesAndEffects`)
 *   - Skill PP / locked / fifth-move sync (`syncMovesFromServer`, `applyServerLockedSkills`)
 *   - Fighter creation & per-turn server snapshot reconciliation (`makeFighter`, `applyPetSnapshot`)
 *   - HUD UI summary formatting (`summarizeResistance`, `summarizeFighterUi`)
 */
import {skillPools} from '../../simulator/engine.mjs';
import {engineStatusFromClient} from '../../simulator/statuses.mjs';
import {getPublicNeutralStats} from '../live-memory.mjs';
import {
  DEFAULT_FALLBACK_STATS,
  clampInt,
  findPetSlot,
  makeCounter,
  normalizeStageDict,
  validSkills,
} from './normalize.mjs';

// Effect spec.op values that always correspond to authoritative server signs
// (134 亮节, 135 威怯, 136 武诛, 207 讨, 214 八方真武帝, 217 没夜之月).
export const AUTH_SIGN_EFFECT_OPS = new Set([
  'liangjie',
  'weiqie',
  'wuzhu',
  'dihuangTao',
  'bafangZhenwudi',
  'moonNight',
]);

// Non-persistent per-fighter traitState keys that clear on switch-out.
export const SWITCH_CLEARED_SERVER_TRAIT_KEYS = [
  'xinghuangProtectActive',
  'xinghuangProtectTurns',
  'moruier:blessing',
  'leiyi:awaken',
  'iceCurseTurns',
  'aiou:duel',
  'aiou:duelConvertFifth',
  'aiou:duelDefeat',
  'keleifudeConstructs',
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

// Active-fighter transient traitState keys always emitted in `snap.signs` when active,
// so absence from an authoritative `snap.signs` array means they expired / are 0.
export const ABSENCE_CLEARED_TRAIT_KEYS = [
  'counter:jisha',
  'counter:sushuang',
  'xinghuangProtectActive',
  'xinghuangProtectTurns',
  'moruier:blessing',
  'leiyi:awaken',
  'iceCurseTurns',
  'xy:marks',
  'aiou:duel',
  'aiou:duelConvertFifth',
  'aiou:duelDefeat',
  'keleifudeConstructs',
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
  'ds:compute',
];

const SHENHUN_BIT_ITEMS = [
  [1, 'status'],
  [2, 'statDown'],
  [4, 'percent'],
  [8, 'fixed'],
];

const WUWEI_EVOLVED_FIFTH_IDS = new Set([13739, 13740, 13741, 13742, 13743, 13744]);

export function splitTreeSeaBaseMaxHp(rawMaxHp, tempMaxHp, initMaxHp = 0) {
  const raw = Math.max(1, Number(rawMaxHp || 0));
  const t = Math.max(0, Number(tempMaxHp || 0));
  if (t <= 0) return {baseMaxHp: raw, tempMaxHp: 0};
  const minus = raw - t;
  if (minus > 0 && Math.abs(Math.floor(minus * 0.21) - t) <= 2) {
    return {baseMaxHp: minus, tempMaxHp: t};
  }
  if (Math.abs(Math.floor(raw * 0.21) - t) <= 2) {
    return {baseMaxHp: raw, tempMaxHp: t};
  }
  const init = Math.max(0, Number(initMaxHp || 0));
  if (init > 0 && raw >= init + t - 2) {
    return {baseMaxHp: init, tempMaxHp: t};
  }
  return {baseMaxHp: raw, tempMaxHp: t};
}

export function reconcileTreeSeaOwner(owner, tempMaxHp) {
  if (!owner) return;
  const t = Math.max(0, Number(tempMaxHp || 0));
  owner.traitState ??= {};
  if (t > 0) {
    const {baseMaxHp} = splitTreeSeaBaseMaxHp(owner.maxHp, t, owner.initMaxHp);
    owner.maxHp = baseMaxHp;
    owner.tempMaxHp = t;
    owner.traitState.maluo2190TempMaxHp = t;
    if (owner.hp > baseMaxHp + t) owner.hp = baseMaxHp + t;
  } else {
    const prevT = Math.max(0, Number(owner.tempMaxHp || owner.traitState.maluo2190TempMaxHp || 0));
    if (prevT > 0 && owner.initMaxHp > 0 && owner.maxHp >= owner.initMaxHp + prevT - 2) {
      owner.maxHp = owner.initMaxHp;
    }
    owner.tempMaxHp = 0;
    delete owner.traitState.maluo2190TempMaxHp;
    if (owner.hp > owner.maxHp) owner.hp = owner.maxHp;
  }
}

const WUXING_SIGN_NAMES = {
  196: '金之肃革',
  197: '木之伸曲',
  198: '水之掩藏',
  199: '火土之烈岩',
};

// Declarative table for simple counter signs: signId -> {key, max?, extra?}
const COUNTER_SIGN_TABLE = new Map([
  [24,  {key: 'zy:ld', max: 7}],
  [83,  {key: 'moruier:cores', max: 3}],
  [101, {key: 'counter:chiyong'}],
  [102, {key: 'counter:starDial', max: 12}],
  [110, {key: 'counter:jisha', max: 3}],
  [111, {key: 'counter:sushuang', max: 300}],
  [121, {key: 'counter:devilCurse'}],
  [125, {key: 'counter:fengxie', max: 4}],
  [126, {key: 'counter:liuhunGu', max: 4}],
  [127, {key: 'ds:compute'}],
  [130, {key: 'counter:niming', max: 5}],
  [131, {key: 'counter:huanggu', max: 5}],
  [133, {key: 'counter:heroGlory', max: 5}],
  [155, {key: 'counter:ningjie', max: 5}],
  [156, {key: 'counter:qionghua', max: 4}],
  [189, {key: 'counter:yanjiu', extra: {l: 1}}],
  [205, {key: 'counter:chenlv', max: 4}],
  [216, {key: 'counter:mirror', max: 4}],
  [229, {key: 'yueying:dongtianji'}],
]);

// Declarative table for scalar integer traitState signs: signId -> {key, max?, useDur?}
const SCALAR_SIGN_TABLE = new Map([
  [30,  {key: 'yingzhengSeals', max: 6}],
  [31,  {key: 'yingzhengJunlinTurns', useDur: true}],
  [75,  {key: 'kongyuanPoems', max: 12}],
  [86,  {key: 'xituoWill', max: 20}],
  [147, {key: 'leoSundial', max: 5}],
  [148, {key: 'leoZhoubian', max: 5}],
  [175, {key: 'glBailian', max: 3}],
  [194, {key: 'glThunder'}],
  [195, {key: 'glRongguang', max: 3}],
  [201, {key: 'iceCurseTurns', useDur: true}],
]);

// Declarative table for authoritative turn/soul effect signs: signId -> factory(dur)
const EFFECT_SIGN_TABLE = new Map([
  [134, dur => ({id: 2009, signId: 134, kind: 'turn', turns: dur, hits: null, shield: null, bind: 'target', origin: 'soul', _serverAuth: true, spec: {op: 'liangjie'}})],
  [135, dur => ({id: 2009, signId: 135, kind: 'turn', turns: dur, hits: null, shield: null, bind: 'target', origin: 'soul', _serverAuth: true, spec: {op: 'weiqie'}})],
  [136, dur => ({id: 2009, signId: 136, kind: 'turn', turns: dur, hits: null, shield: null, bind: 'target', origin: 'soul', _serverAuth: true, spec: {op: 'wuzhu'}})],
  [207, () => ({id: 2149, signId: 207, kind: 'turn', turns: null, hits: null, shield: null, bind: 'target', origin: 'soul', _serverAuth: true, spec: {op: 'dihuangTao'}})],
  [214, dur => ({id: 2144, signId: 214, kind: 'turn', turns: dur, hits: null, shield: null, bind: 'self', origin: 'soul', _serverAuth: true, spec: {op: 'bafangZhenwudi'}})],
  [217, dur => ({id: 2579, signId: 217, kind: 'turn', turns: dur, hits: null, shield: null, bind: 'target', _serverAuth: true, spec: {op: 'moonNight', celestialKind: 'moon'}})],
]);

export function translateResistance(resObj) {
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

export function translateStatusesAndEffects(statusList, signsList, maxHp, fighterMonsterId = 0) {
  const statuses = [];
  const effects = [];
  const traitState = {};
  const sideStatePatch = {};
  const hasAuthSigns = Array.isArray(signsList);

  for (const s of statusList || []) {
    const cid = Number(s.id);
    const turns = Number(s.turns ?? 1);
    // Client index 17/18 (免疫) map to engine status immunity effect 48; index 21 is 抵抗异常 (status 39, tab 3).
    if (cid === 17 || cid === 18) {
      effects.push({id: 48, kind: 'round', turns, immuneStatus: true, _serverAuth: true});
      continue;
    }
    const engId = engineStatusFromClient(cid);
    if (engId != null) {
      statuses.push({id: engId, turns});
    }
  }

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

    // 1. Declarative counter signs
    const counterSpec = COUNTER_SIGN_TABLE.get(sid);
    if (counterSpec) {
      const val = counterSpec.max != null ? clampInt(lv, 0, counterSpec.max) : Math.max(0, lv);
      traitState[counterSpec.key] = makeCounter(val, counterSpec.extra || null);
      continue;
    }

    // 2. Declarative scalar integer signs
    const scalarSpec = SCALAR_SIGN_TABLE.get(sid);
    if (scalarSpec) {
      const rawVal = scalarSpec.useDur ? dur : lv;
      traitState[scalarSpec.key] = scalarSpec.max != null ? clampInt(rawVal, 0, scalarSpec.max) : Math.max(0, rawVal);
      continue;
    }

    // 3. Declarative authoritative effect signs
    const effectFactory = EFFECT_SIGN_TABLE.get(sid);
    if (effectFactory) {
      effects.push(effectFactory(dur));
      continue;
    }

    // 4. Composite / custom-encoded server signs
    switch (sid) {
      case 60:
      case 100:
      case 179:
        effects.push({
          id: 1440, signId: sid, kind: 'turn', turns: null, hits: null, shield: null,
          bind: 'self', countBased: true, immuneStatus: true, _serverAuth: true,
          spec: {op: 'immuneStatusCharges', left: dur},
        });
        continue;

      case 33:
        if (sp > 0) {
          traitState['xin:hp'] = {k: 'counter', a: 1, p: Math.max(1, maxHp), l: 0, b: 0, e: 0, n: sp};
        }
        if (lv > 0) sideStatePatch.xinMarkTurns = lv;
        continue;

      case 45:
        traitState['weiyue:yongjun'] = {k: 'state', a: 1, p: 0, l: 1, b: 0, e: 0};
        continue;
      case 46:
        traitState['weiyue:jueyuan'] = {k: 'state', a: 1, p: 0, l: 1, b: 0, e: 0};
        continue;

      case 48: hasWuxinScaleSign = true; wuxinBits |= 1; continue;
      case 49: hasWuxinScaleSign = true; wuxinBits |= 2; continue;
      case 50: hasWuxinScaleSign = true; wuxinBits |= 4; continue;
      case 51: hasWuxinScaleSign = true; wuxinBits |= 8; wuxinWhiteTurns = dur; continue;

      case 62:
        traitState.xinghuangProtectActive = true;
        traitState.xinghuangProtectTurns = dur;
        continue;

      case 68: traitState['xy:form'] = {k: 'state', a: 1, v: 'shengyu'}; continue;
      case 69: traitState['xy:form'] = {k: 'state', a: 1, v: 'xieyan'}; continue;
      case 70: hasXyMarks = true; xyShenggao = clampInt(lv, 0, 3); continue;
      case 71: hasXyMarks = true; xyXiehui = clampInt(lv, 0, 3); continue;

      case 77: hasSuojieMh = true; suojieMq = clampInt(lv, 0, 3); continue;
      case 78: hasSuojieMh = true; suojieHl = clampInt(lv, 0, 3); continue;

      case 84:
        traitState['moruier:blessing'] = {k: 'turns', a: 1, p: 0, l: dur, b: 0, e: 0};
        continue;
      case 87:
        if (lv > 0 || rounds > 0) {
          traitState.xituoDestinyShelter = true;
          traitState['xituo:destinyShelter'] = {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0};
        }
        continue;
      case 93: {
        const constructs = [];
        for (let bit = 0; bit < 4; bit++) {
          if ((lv & (1 << bit)) !== 0) constructs.push(bit + 1);
        }
        traitState.keleifudeConstructs = constructs;
        continue;
      }
      case 97:
        traitState['lusiwang:starSea'] = {k: 'turns', a: 1, p: 0, l: Math.max(1, dur), b: 0, e: 0};
        continue;
      case 114:
        sideStatePatch.pishenFeathers = Math.max(0, lv);
        continue;

      case 118: {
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
      case 120: {
        const reversed = (lv & 128) !== 0;
        const bits = lv & 127;
        const path = (bits & 4) ? 2 : (bits & 2) ? 1 : (bits & 1) ? 0 : clampInt(bits, 0, 2);
        traitState['wudao:state'] = {k: 'counter', a: 1, p: reversed ? 1 : 0, l: 0, b: 0, e: 0, n: path};
        continue;
      }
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
      case 143: {
        const tMax = Math.max(0, sp > 0 ? sp : lv);
        sideStatePatch._treeSea = {active: true, tempMaxHp: tMax, ownerId: 3739};
        if (fighterMonsterId === 3739) {
          traitState.maluo2190TempMaxHp = tMax;
        }
        continue;
      }
      case 160:
        if (lv > 0) traitState['sate:dust'] = {k: 'times', a: 1};
        continue;
      case 182:
        if (lv > 0) traitState['aiou:duel'] = {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0};
        continue;
      case 183:
        if (lv > 0) traitState['aiou:duelDefeat'] = {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0};
        continue;
      case 196:
      case 197:
      case 198:
      case 199:
        wuxingPatch ??= {};
        wuxingPatch[WUXING_SIGN_NAMES[sid]] = dur;
        continue;
      case 209: oscarPatch ??= {}; oscarPatch.rong = true; continue;
      case 210: oscarPatch ??= {}; oscarPatch.shuang = true; continue;
      case 211: oscarPatch ??= {}; oscarPatch.can = true; continue;
      case 218: {
        const layers = clampInt(lv, 0, 5);
        traitState['counter:qitun'] = makeCounter(layers, {l: 1});
        if (layers >= 5) {
          traitState['xuanwu:bafangPerm'] = {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0};
        }
        continue;
      }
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
      case 227:
        if (lv >= 0) {
          traitState['counter:shentu'] = {...makeCounter(clampInt(lv % 10, 0, 7)), p: lv >= 100 ? 1 : 0};
        }
        continue;
      default:
        break;
    }

    if (rounds > 0) {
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
  if (wuxingPatch) sideStatePatch.wuxing = wuxingPatch;
  if (oscarPatch) sideStatePatch.oscarBlessings = oscarPatch;

  return {statuses, effects, traitState, sideStatePatch, hasAuthSigns};
}

export function tagMovesWithFifth(skills, monster) {
  const clean = validSkills(skills);
  if (clean.length === 0) return [];
  const fifthSet = monster ? new Set(skillPools(monster).fifth) : new Set();
  const out = [];
  let hasExplicitFifth = false;
  for (const sk of clean) {
    const id = Number(sk.id ?? 0);
    if (!id) continue;
    const isFifth = fifthSet.has(id) || WUWEI_EVOLVED_FIFTH_IDS.has(id);
    if (isFifth) hasExplicitFifth = true;
    out.push({id, pp: Math.max(0, Number(sk.pp ?? 5)), fifth: isFifth});
  }
  if (!hasExplicitFifth && out.length === 5) {
    out[4].fifth = true;
  }
  return out;
}

export function applyServerLockedSkills(fighter, lockedSkills) {
  if (!fighter || !Array.isArray(fighter.moves) || !Array.isArray(lockedSkills) || !lockedSkills.length) return;
  for (let i = 0; i < fighter.moves.length && i < lockedSkills.length; i++) {
    const mv = fighter.moves[i];
    if (!mv) continue;
    const v = Number(lockedSkills[i] ?? 0);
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

export function syncMovesFromServer(fighter, serverSkills, monsterById, {revealAllMoves = true, lockedSkills = null} = {}) {
  const clean = validSkills(serverSkills);
  if (!fighter || !clean.length) return;
  if (!revealAllMoves) {
    // Live Fog-of-War: never read opponent skill IDs or server PP from 2505/2407,
    // even for moves the opponent has previously cast (hides random PP clears, PP potions,
    // PP-saving gems/souls, and unrevealed moveset slots).
    return;
  }
  const mon = monsterById.get(fighter.monsterId) ?? null;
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
}

export function makeFighter(pet, suitId, {data, monsterById, revealed = true, forceFullHp = false} = {}) {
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
  const petType = Number((forceFullHp ? 0 : pet.btl_elemtype) || pet.base?.type || mon?.Type || 1);
  const soulEff = Array.isArray(pet.effects)
    ? pet.effects.find(e => Number(e?.status) === 5 && Number(e?.effect_id) > 0)
    : null;

  return {
    monsterId: Number(pet.pet_id ?? 0),
    name: pet.name || mon?.DefName || `PET_${pet.pet_id}`,
    catchTime: Number(pet.catch_time ?? 0),
    soulEffectId: soulEff ? Number(soulEff.effect_id) : null,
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

export function applySideSignPatch(state, side, sideStatePatch, hasAuthSigns) {
  if (!state || side == null || side < 0 || side > 1) return;
  if (!Array.isArray(state.sideState)) state.sideState = [{}, {}];
  if (!Array.isArray(state._serverSideState)) state._serverSideState = [{}, {}];
  if (!Array.isArray(state._serverClearedSideKeys)) state._serverClearedSideKeys = [new Set(), new Set()];
  if (!Array.isArray(state.treeSea)) state.treeSea = [null, null];
  if (!Array.isArray(state._serverTreeSea)) state._serverTreeSea = [undefined, undefined];
  const ss = state.sideState[side] || (state.sideState[side] = {});
  const authSs = state._serverSideState[side];
  const clearedSs = state._serverClearedSideKeys[side];

  const team = state.teams?.[side] || [];
  const maluo = team.find(m => m && m.monsterId === 3739) || null;
  if (sideStatePatch._treeSea) {
    const tsRec = {
      active: true,
      tempMaxHp: Math.max(0, Number(sideStatePatch._treeSea.tempMaxHp || 0)),
      ownerId: 3739,
    };
    state.treeSea[side] = tsRec;
    state._serverTreeSea[side] = {...tsRec};
    if (maluo) {
      reconcileTreeSeaOwner(maluo, tsRec.tempMaxHp);
      maluo._serverTs ??= {};
      maluo._serverTs.maluo2190TempMaxHp = tsRec.tempMaxHp;
      maluo._serverClearedTraitKeys?.delete('maluo2190TempMaxHp');
    }
  } else if (hasAuthSigns) {
    state.treeSea[side] = null;
    state._serverTreeSea[side] = null;
    if (maluo) {
      reconcileTreeSeaOwner(maluo, 0);
      if (maluo._serverTs) delete maluo._serverTs.maluo2190TempMaxHp;
      maluo._serverClearedTraitKeys ??= new Set();
      maluo._serverClearedTraitKeys.add('maluo2190TempMaxHp');
    }
  }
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

export function applyPetSnapshot(fighter, snap, petMeta, monsterById, {revealAllMoves = true, state = null, side = null} = {}) {
  if (!fighter) return;
  fighter._hasAuthType = false;
  if (snap) {
    if (snap.max_hp) fighter.maxHp = Math.max(1, Number(snap.max_hp));
    if (snap.hp != null) fighter.hp = Math.max(0, Number(snap.hp));
    fighter.stages = normalizeStageDict(snap.stages);
    const sp = snap.special || {};
    fighter.shield = Number(sp.shield_round_end ?? sp.shield ?? 0);
    fighter.barrier = Number(sp.barrier_round_end ?? sp.barrier ?? 0);
    const {statuses, effects, traitState, sideStatePatch, hasAuthSigns} = translateStatusesAndEffects(
      snap.statuses, snap.signs, fighter.maxHp, fighter.monsterId,
    );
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
      if (!('aiou:duel' in traitState)) {
        delete fighter.traitState['aiou:duelConvertFifth'];
        delete fighter._serverTs['aiou:duelConvertFifth'];
        fighter._serverClearedTraitKeys.add('aiou:duelConvertFifth');
      }
      if (fighter.monsterId === 4644 && !('keleifudeConstructs' in traitState)) {
        delete fighter.traitState.keleifudeConstructs;
        delete fighter._serverTs.keleifudeConstructs;
        fighter._serverClearedTraitKeys.add('keleifudeConstructs');
      }
    }
    const prevZyLd = fighter.monsterId === 4421 ? Number(fighter.traitState?.['zy:ld']?.n ?? 0) : 0;
    for (const [tk, tv] of Object.entries(traitState)) {
      if (tk === 'wudao:state' && fighter.traitState?.[tk]) {
        const prev = fighter.traitState[tk];
        const evolvedInLive = prev.n !== tv.n;
        const nextB = evolvedInLive ? Math.max(0, (prev.b ?? 0) - 1) : (prev.b ?? 0);
        const merged = { ...structuredClone(tv), b: nextB, l: prev.l ?? 0, steps: prev.steps ?? 0 };
        fighter.traitState[tk] = merged;
        fighter._serverTs[tk] = structuredClone(tv);
      } else {
        fighter.traitState[tk] = structuredClone(tv);
        fighter._serverTs[tk] = structuredClone(tv);
      }
      fighter._serverClearedTraitKeys.delete(tk);
    }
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
      fighter._hasAuthType = true;
    } else if (fighter.monsterId === 3311 && Array.isArray(snap.signs)) {
      const sg227 = snap.signs.find(x => Number(x.id) === 227);
      if (sg227) {
        fighter.type = Number(sg227.lv ?? 0) >= 100 ? 223 : 65;
        fighter._hasAuthType = true;
      }
    }
    if (validSkills(snap.skills).length) {
      const effectiveLocked = Array.isArray(snap.locked_skills)
        ? snap.locked_skills
        : (revealAllMoves ? [0, 0, 0, 0, 0] : null);
      syncMovesFromServer(fighter, snap.skills, monsterById, {revealAllMoves, lockedSkills: effectiveLocked});
      if (revealAllMoves && fighter.monsterId === 4661) {
        const evolved = validSkills(snap.skills).find(sk => WUWEI_EVOLVED_FIFTH_IDS.has(Number(sk.id)));
        if (evolved) {
          const tier = clampInt(Number(evolved.id) - 13738, 1, 6);
          const rec = makeCounter(tier);
          fighter.traitState['wuwei:guali'] = rec;
          fighter._serverTs['wuwei:guali'] = structuredClone(rec);
          fighter._serverClearedTraitKeys?.delete('wuwei:guali');
        }
      }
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

export function clearSwitchedOutState(f) {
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

export function applyBenchHpList(team, benchList, liveView, isFoe, liveFow = true) {
  if (!Array.isArray(benchList) || !benchList.length) return;
  for (const b of benchList) {
    const ct = Number(b.catch_time ?? b.id ?? 0);
    const pid = Number(b.pet_id ?? 0);
    const slot = findPetSlot(team, {catchTime: ct, petId: pid});
    if (slot < 0) continue;
    const f = team[slot];
    const maxHp = Number(b.max_hp ?? 0);
    const hp = Math.max(0, Number(b.hp ?? f.hp));
    if (isFoe && liveFow) {
      // Live Fog-of-War: only bench death (Pokéball gray-out, hp === 0) is publicly observable;
      // never leak live server bench HP changes (off-field heals / chip damage) from 2505 changehps.
      if (hp === 0) {
        f.hp = 0;
        if (liveView) liveView.lastSeenHp[slot] = 0;
      }
      continue;
    }
    if (maxHp > 0) {
      if (f.monsterId === 3739 && (f.tempMaxHp || 0) > 0) {
        const {baseMaxHp} = splitTreeSeaBaseMaxHp(maxHp, f.tempMaxHp, f.initMaxHp);
        f.maxHp = baseMaxHp;
        f.hp = Math.min(hp, baseMaxHp + f.tempMaxHp);
      } else {
        f.maxHp = maxHp;
        f.hp = Math.min(hp, maxHp);
      }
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

export function summarizeResistance(res) {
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

export function summarizeFighterUi(f, rawPet, latestSnap, suitName, revealFull) {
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
    max_hp: f.maxHp + (f.tempMaxHp || 0),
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
