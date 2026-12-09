import fs from 'node:fs';
import path from 'node:path';

const CFG_JSON_DIR = process.env.SEER_CFG_JSON_DIR || path.resolve('Seer/seer_cfg/json');
const text = fs.readFileSync(path.join(CFG_JSON_DIR, 'effectDes.ini'), 'utf8');
const blocks = [...text.matchAll(/\[(\d+)\]\r?\n([\s\S]*?)(?=\r?\n\[\d+]|$)/g)];
const items = blocks.map(([, id, body]) => {
  const get = (k) => (body.match(new RegExp(`^${k}=(.*)$`, 'm')) || [])[1]?.trim() ?? '';
  return {
    id: +id,
    desc: get('desc'),
    kind: +get('kind') || 0,
    kinddes: get('kinddes'),
    tab: +get('tab') || 0,
    icon: get('icon'),
    monster: get('monster'),
  };
});

const kind2 = items.filter((i) => i.kind === 2).sort((a, b) => a.id - b.id);
const tabGroups = {
  control: kind2.filter((i) => i.tab === 1),
  weaken: kind2.filter((i) => i.tab === 2),
  otherTab: kind2.filter((i) => i.tab === 3),
  noTab: kind2.filter((i) => i.tab === 0),
};

const skillText = fs.readFileSync(path.join(CFG_JSON_DIR, 'skill_effect.ini'), 'utf8');
const sideText = fs.readFileSync(path.join(CFG_JSON_DIR, 'SideEffects.ini'), 'utf8');
const applyIds = [10, 11, 12, 14, 15, 16, 20, 22];
const applies = {};
for (const id of applyIds) {
  const block = skillText.match(new RegExp(`\\[${id}\\]([\\s\\S]*?)(?=\\n\\[\\d+\\]|$)`));
  const side = sideText.match(new RegExp(`\\[${id}\\]\\r?\\ndes=(.+)`));
  applies[id] = {
    argsNum: block ? (block[1].match(/argsNum=(\d+)/) || [])[1] : null,
    info: block ? (block[1].match(/info=(.*)/) || [])[1] : null,
    des: side ? side[1] : null,
  };
}

const report = {
  totalEffectDes: items.length,
  kindCounts: Object.fromEntries(
    [...new Set(items.map((i) => i.kind))].map((k) => [k, items.filter((i) => i.kind === k).length]),
  ),
  abnormalKind2Count: kind2.length,
  byTab: {
    '1_control': tabGroups.control.length,
    '2_weaken': tabGroups.weaken.length,
    '3_other': tabGroups.otherTab.length,
    '0_none': tabGroups.noTab.length,
  },
  statuses: kind2,
  skillApplies: applies,
};

fs.writeFileSync(new URL('../docs/status-catalog.json', import.meta.url), JSON.stringify(report, null, 2), 'utf8');

const md = [];
md.push('# 异常状态目录（来自客户端 effectDes）');
md.push('');
md.push(`统计日期依据本地 \`seer_cfg/json/effectDes.ini\`。`);
md.push('');
md.push(`- effectDes 总条目：${items.length}`);
md.push(`- **kind=2（异常状态）**：${kind2.length} 个`);
md.push(`- tab=1 控制类：${tabGroups.control.length}`);
md.push(`- tab=2 弱化类：${tabGroups.weaken.length}`);
md.push(`- tab=3：${tabGroups.otherTab.length}`);
md.push('');
md.push('## 完整列表');
md.push('');
md.push('| ID | 名称 | tab | 说明 |');
md.push('|---:|---|---:|---|');
for (const s of kind2) {
  md.push(`| ${s.id} | ${s.kinddes} | ${s.tab} | ${s.desc.replace(/\|/g, '\\|')} |`);
}
md.push('');
md.push('## 常见施加用技能效果（SideEffect）');
md.push('');
for (const [id, info] of Object.entries(applies)) {
  md.push(`- 效果 ${id}（argsNum=${info.argsNum}）：${info.info || info.des}`);
}
fs.writeFileSync(new URL('../docs/status-catalog.md', import.meta.url), md.join('\n'), 'utf8');
console.log(JSON.stringify({
  total: items.length,
  kind2: kind2.length,
  tabs: report.byTab,
  names: kind2.map((s) => `${s.id}:${s.kinddes}`),
}, null, 2));
