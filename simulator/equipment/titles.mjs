/**
 * Titles (称号). Flat panel bonuses verified from decoded client `achievements.json`.
 */

const ALIASES = {
  神话: 'shenhua',
  星光之旅: 'xingguang_zhilv',
  星光铸就者: 'xingguang_zhujiuzhe',
  星光铸造者: 'xingguang_zhujiuzhe',
  xingguang_zhuzaozhe: 'xingguang_zhujiuzhe',
};

export const TITLES = {
  shenhua: {
    id: 'shenhua',
    speNameBonus: 300,
    name: '神话',
    bonus: {hp: 100, def: 25, spDef: 25},
    description: '体力+100，防御+25，特防+25',
    source: 'achievements.json SpeNameBonus=300（2018年年费VIP）',
  },
  xingguang_zhilv: {
    id: 'xingguang_zhilv',
    speNameBonus: 494,
    name: '星光之旅',
    bonus: {hp: 40, atk: 30, def: 30, spAtk: 30, spDef: 30, spd: 25},
    description: '攻击+30，特攻+30，防御+30，特防+30，速度+25，体力+40',
    source: 'achievements.json SpeNameBonus=494（15周年星光之旅）',
  },
  xingguang_zhujiuzhe: {
    id: 'xingguang_zhujiuzhe',
    speNameBonus: 591,
    name: '星光铸就者',
    bonus: {hp: 80, atk: 40, spAtk: 40, spd: 10},
    description: '攻击+40，特攻+40，速度+10，体力+80',
    source: 'achievements.json SpeNameBonus=591（星光拾忆）',
  },
};

export function titleById(id) {
  if (id == null || id === '') return null;
  const key = ALIASES[id] ?? id;
  const row = TITLES[key];
  if (!row) throw Error(`未知称号 ${id}`);
  return row;
}

export function listTitles() {
  return Object.values(TITLES);
}
