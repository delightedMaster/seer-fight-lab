import fs from 'node:fs';
import path from 'node:path';

const CFG_JSON_DIR = process.env.SEER_CFG_JSON_DIR || path.resolve('Seer/seer_cfg/json');

function decode(buf) {
  const utf8 = buf.toString('utf8');
  if (utf8.includes('中毒') || utf8.includes('命中后')) return utf8;
  return new TextDecoder('gbk').decode(buf);
}

const side = decode(fs.readFileSync(path.join(CFG_JSON_DIR, 'SideEffects.ini')));
const skill = decode(fs.readFileSync(path.join(CFG_JSON_DIR, 'skill_effect.ini')));

const keywords = [
  '衰弱', '感染', '束缚', '失神', '冰封', '瘫痪', '失明', '易燃', '焚烬', '诅咒',
  '沉默', '流血', '混乱', '寄生', '石化', '麻痹', '中毒', '烧伤', '冻伤', '害怕', '睡眠', '疲惫',
  '烈焰', '致命诅咒', '虚弱诅咒',
];
const hits = [];
for (const block of side.matchAll(/\[(\d+)\]\r?\ndes=(.+)/g)) {
  const [, id, des] = block;
  if (!keywords.some((k) => des.includes(k))) continue;
  const sk = skill.match(new RegExp(`\\[${id}\\]([\\s\\S]*?)(?=\\n\\[\\d+\\]|$)`));
  hits.push({
    id: +id,
    des,
    argsNum: sk ? +(sk[1].match(/argsNum=(\d+)/) || [])[1] : null,
    info: sk ? (sk[1].match(/info=(.*)/) || [])[1] : null,
  });
}
hits.sort((a, b) => a.id - b.id);
fs.writeFileSync(
  new URL('../docs/status-inflict-candidates.json', import.meta.url),
  JSON.stringify(hits, null, 2),
  'utf8',
);
console.log(hits.map((h) => `${h.id}\targs=${h.argsNum}\t${h.des}`).join('\n'));
