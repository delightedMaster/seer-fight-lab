import fs from 'node:fs';
const text = fs.readFileSync('D:/game/seer/seer_cfg/json/SideEffects.ini', 'utf8');
const t2 = fs.readFileSync('D:/game/seer/seer_cfg/json/skill_effect.ini', 'utf8');
const ids = [13, 44, 46, 47, 48, 49, 50, 180, 821, 856];
for (const id of ids) {
  const m = text.match(new RegExp(`\\[${id}\\]\\r?\\ndes=(.+)`));
  console.log('SE', id, m ? m[1] : 'MISS');
}
for (const id of ids) {
  const block = t2.match(new RegExp(`\\[${id}\\]([\\s\\S]*?)(?=\\n\\[\\d+\\]|$)`));
  if (!block) { console.log('SK', id, 'MISS'); continue; }
  const args = (block[1].match(/argsNum=(\d+)/) || [])[1];
  const info = (block[1].match(/info=(.*)/) || [])[1];
  const fmt = (block[1].match(/formattingAdjustment=(.*)/) || [])[1];
  console.log('SK', id, {args, info, fmt});
}
const ed = fs.readFileSync('D:/game/seer/seer_cfg/json/effectDes.ini', 'utf8');
const e173 = ed.match(/\[173\]([\s\S]*?)(?=\n\[\d+\]|$)/);
console.log('effectDes173', e173?.[1]?.trim());
