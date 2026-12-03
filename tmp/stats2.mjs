import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync('C:/Users/Lenovo/.dsh/soulweave/soul-memory.db', { readOnly: true });
const t = new Map(db.prepare('select id, text from summary').all().map(r=>[r.id, r.text]));
const norm = (s)=>String(s||'').replace(/\s+/g,'').toLowerCase();
const rows = fs.readFileSync('tmp/fact-judge-single.jsonl','utf8').split('\n').filter(Boolean).map(l=>JSON.parse(l));
const same = rows.filter(r=>r.same);
console.log('judged', rows.length, 'same', same.length, (same.length/rows.length*100).toFixed(1)+'%');
// sanity: unrelated check
function grams(s){const a=new Set();for(let i=0;i+3<s.length;i++)a.add(s.slice(i,i+3));return a;}
let unrelated = 0;
for (const r of same) {
  const ga = grams(norm(t.get(r.a))), gb = grams(norm(t.get(r.b)));
  let inter = 0; for (const g of ga) if (gb.has(g)) inter++;
  const j = inter / Math.max(1, Math.min(ga.size, gb.size));
  if (j < 0.15) unrelated++;
}
console.log('same=true with 3-gram containment <0.15:', unrelated, '/', same.length, (unrelated/same.length*100).toFixed(1)+'%');
const buckets = [[0.82,0.86],[0.86,0.90],[0.90,0.93],[0.93,0.96],[0.96,1.0]];
for (const [lo,hi] of buckets) { const b = rows.filter(r=>r.cos>=lo&&r.cos<hi); const s=b.filter(r=>r.same); console.log(`cos ${lo}-${hi}: n=${b.length} same=${s.length} (${b.length?(s.length/b.length*100).toFixed(0):0}%)`); }
fs.writeFileSync('tmp/fact-judge-single-unique.json', JSON.stringify(rows),'utf8');
