import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync('C:/Users/Lenovo/.dsh/soulweave/soul-memory.db', { readOnly: true });
const t = new Map(db.prepare('select id, text from summary').all().map(r=>[r.id, r.text]));
const norm = (s) => String(s||'').replace(/\s+/g,'').replace(/[，。！？；：、,.;:!?'"”‘’（）()【】\[\]…—\-]/g,'').toLowerCase();
const all = JSON.parse(fs.readFileSync('tmp/fact-judge-unique.json','utf8'));
const claimsSame = all.filter(r => r.same && /完全(相同|一致)|相同文本|一模一样/.test(r.why));
let mismatch = 0;
for (const r of claimsSame) {
  const a = norm(t.get(r.a)), b = norm(t.get(r.b));
  // allow one to be prefix of other (anchor -> conclusion)
  if (!(a === b || a.startsWith(b) || b.startsWith(a))) mismatch++;
}
console.log('same=true with "完全同文" why:', claimsSame.length, 'text mismatch:', mismatch, '=', (mismatch/claimsSame.length*100).toFixed(1)+'%');
// overall: same=true where texts are clearly unrelated (zero 4-gram overlap)
function grams(s){const a=new Set();for(let i=0;i+3<s.length;i++)a.add(s.slice(i,i+4));return a;}
let unrelated = 0, tot = 0;
for (const r of all.filter(x=>x.same)) {
  const ga = grams(norm(t.get(r.a))), gb = grams(norm(t.get(r.b)));
  let inter = 0; for (const g of ga) if (gb.has(g)) inter++;
  const j = inter / Math.max(1, Math.min(ga.size, gb.size));
  tot++;
  if (j < 0.15) unrelated++;
}
console.log('same=true with 4-gram containment <0.15:', unrelated, '/', tot, '=', (unrelated/tot*100).toFixed(1)+'%');
