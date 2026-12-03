import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
const db = new DatabaseSync('C:/Users/Lenovo/.dsh/soulweave/soul-memory.db', { readOnly: true });
const rows = db.prepare('select id, term, df from kw').all();
const EXT = /\.(md|mjs|cjs|js|ts|tsx|jsx|json|jsonl|py|ps1|sh|yml|yaml|db|txt|log|css|html|xml|toml|ini|csv|png|jpg|zst|mjs)$/i;
function shape(t) {
  const s = t.trim();
  if (!s) return 'empty';
  if (/[\\/]/.test(s) || EXT.test(s)) return 'path';
  if (/^[a-zA-Z_][\w.-]*:/.test(s)) return 'tagged';
  if (/^[\x00-\x7F]+$/.test(s)) {
    if (/^[a-zA-Z0-9_.-]+$/.test(s)) return 'ascii-ident';
    return 'ascii-other';
  }
  if (/^[\u4e00-\u9fff]+$/.test(s)) return s.length === 1 ? 'cjk-1' : (s.length <= 2 ? 'cjk-2' : 'cjk-3plus');
  if (/[\u4e00-\u9fff]/.test(s)) return 'mixed';
  return 'other';
}
const stat = new Map();
for (const r of rows) {
  const sh = shape(r.term);
  let o = stat.get(sh); if (!o) stat.set(sh, o = { n: 0, df1: 0, df2: 0, df3plus: 0, sumDf: 0, samples: [] });
  o.n++; o.sumDf += r.df;
  if (r.df === 1) o.df1++; else if (r.df === 2) o.df2++; else o.df3plus++;
  if (o.samples.length < 6) o.samples.push(r.term);
}
const out = [];
out.push('| shape | n | df=1 | df=2 | df>=3 | avgDf | samples |');
out.push('|---|---|---|---|---|---|---|');
for (const [k, v] of [...stat.entries()].sort((a, b) => b[1].n - a[1].n)) {
  out.push(`| ${k} | ${v.n} | ${v.df1} | ${v.df2} | ${v.df3plus} | ${(v.sumDf/v.n).toFixed(2)} | ${v.samples.map(x=>x.replace(/\|/g,'/')).join(' · ')} |`);
}
fs.writeFileSync('tmp/kw-shape-stats.md', out.join('\n'));
console.log(out.join('\n'));
