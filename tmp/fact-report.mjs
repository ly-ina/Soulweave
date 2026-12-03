import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import { detectFactKey } from '../core/tree/fact-key.mjs';
const db = new DatabaseSync('C:/Users/Lenovo/.dsh/soulweave/soul-memory.db', { readOnly: true });
const sums = db.prepare('select id, text, zone, primary_frag_id from summary').all();
const groups = new Map();
let trivial = 0;
for (const s of sums) {
  const k = detectFactKey(s.text);
  if (!k) { trivial++; continue; }
  let g = groups.get(k.key);
  if (!g) groups.set(k.key, g = { kind: k.kind, value: k.value, ids: [] });
  g.ids.push(s.id);
}
const inject = [...groups.values()].filter(g => g.kind === 'inject');
const text = [...groups.values()].filter(g => g.kind === 'text');
const merged = [...groups.values()].filter(g => g.ids.length > 1);
const lines = [];
lines.push('# fact-key 归并报告（只读）');
lines.push('');
lines.push(`summary 总数 ${sums.length}`);
lines.push(`不进事实层（纯应答/空） ${trivial}`);
lines.push(`可归并进事实层 ${sums.length - trivial}`);
lines.push(`事实键总数 ${groups.size}（inject ${inject.length} + text ${text.length}）`);
lines.push(`发生归并的键 ${merged.length}，覆盖摘要 ${merged.reduce((a,g)=>a+g.ids.length,0)}`);
lines.push('');
lines.push('## 注入类（每条都是一个事实节点）');
lines.push('| key | 摘要数 | 样例 |');
lines.push('|---|---|---|');
for (const g of inject.sort((a,b)=>b.ids.length-a.ids.length)) lines.push(`| ${g.value ? groups.get([...groups.keys()].find(k=>groups.get(k)===g))?.kind : ''} | ${g.ids.length} | ${g.ids.length} | ${(g.value||'').replace(/\|/g,'/').slice(0,50)} |`);
lines.push('');
lines.push('## 完全同文 top 15');
lines.push('| 摘要数 | 文本 |');
lines.push('|---|---|');
for (const g of text.sort((a,b)=>b.ids.length-a.ids.length).slice(0,15)) lines.push(`| ${g.ids.length} | ${(g.value||'').replace(/\|/g,'/').slice(0,60)} |`);
fs.writeFileSync('tmp/fact-nodes-report.md', lines.join('\n'));
console.log(lines.join('\n'));
