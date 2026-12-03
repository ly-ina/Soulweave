import fs from 'node:fs';
const all = JSON.parse(fs.readFileSync('tmp/pairs-neither.json','utf8'));
const isTemplate = (s) => /^\[curator\] 上下文 \d+%/.test(s) || /^L1 整页缩略：\d+px/.test(s) || /^\[model changed:/.test(s) || /^\[记忆巡检\]/.test(s) || /^Background subagent/.test(s) || /^Agent session-/.test(s);
let n = 0;
for (const c of all) if (isTemplate(c.ta) || isTemplate(c.tb)) n++;
console.log('template pairs', n, '/', all.length, (n/all.length*100).toFixed(1)+'%');
const rest = all.filter(c => !isTemplate(c.ta) && !isTemplate(c.tb));
fs.writeFileSync('tmp/pairs-real.json', JSON.stringify(rest), 'utf8');
console.log('real pairs left', rest.length);
