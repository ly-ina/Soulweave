import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync('C:/Users/Lenovo/.dsh/soulweave/soul-memory.db', { readOnly: true });
const q = (s, ...a) => db.prepare(s).all(...a);
const dup = q(`select text, count(*) c from frag group by text having c>1 order by c desc`);
let total = 0, sumTotal = 0;
const detail = [];
for (const r of dup) {
  const n = q(`select count(*) c from summary s join frag f on f.id=s.primary_frag_id where f.text=?`, r.text)[0].c;
  if (n > 0) { detail.push({ c: r.c, sum: n, text: r.text }); total += n; }
}
detail.sort((a,b)=>b.sum-a.sum);
console.log('repeated frag texts that produced summaries:', detail.length);
console.log('summaries on repeated frag texts:', total, '/ 9221 =', (total/9221*100).toFixed(1)+'%');
console.log('--- top by summary count ---');
for (const d of detail.slice(0, 18)) console.log(`frag×${d.c} sum×${d.sum} | ${(d.text||'').replace(/\s+/g,' ').slice(0,75)}`);
// assistant_meta summaries
console.log('--- summaries on assistant_meta frags ---');
console.log(q(`select count(*) c from summary s join frag f on f.id=s.primary_frag_id where f.source_kind='assistant_meta'`)[0].c);
