import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { splitAnchor } from '../core/tree/fact-key.mjs';
const db = new DatabaseSync('C:/Users/Lenovo/.dsh/soulweave/soul-memory.db', { readOnly: true });
const t = new Map(db.prepare('select id, text from summary').all().map(r=>[r.id, r.text]));
const rows = JSON.parse(fs.readFileSync('tmp/fact-edges-candidate.json','utf8'));
const norm = (s)=>String(s||'').replace(/\s+/g,'').toLowerCase();
function grams(s){const a=new Set();for(let i=0;i+2<s.length;i++)a.add(s.slice(i,i+3));return a;}
const out = [];
for (const r of rows) {
  const a = norm(splitAnchor(t.get(r.a)).body), b = norm(splitAnchor(t.get(r.b)).body);
  const ga = grams(a), gb = grams(b);
  let inter = 0; for (const g of ga) if (gb.has(g)) inter++;
  const j = inter / Math.max(1, Math.min(ga.size, gb.size));
  out.push({ ...r, j: round(j) });
}
function round(x){return Math.round(x*1000)/1000;}
const bins = [[0,0.15],[0.15,0.3],[0.3,0.5],[0.5,0.8],[0.8,1.01]];
for (const [lo,hi] of bins) console.log(`3gram ${lo}-${hi}: ${out.filter(o=>o.j>=lo&&o.j<hi).length}`);
console.log('--- both signals (cos>=0.88 OR j>=0.5) ---');
console.log('cos>=0.88:', out.filter(o=>o.cos>=0.88).length);
console.log('j>=0.5:', out.filter(o=>o.j>=0.5).length);
console.log('either:', out.filter(o=>o.cos>=0.88||o.j>=0.5).length);
console.log('both:', out.filter(o=>o.cos>=0.88&&o.j>=0.5).length);
fs.writeFileSync('tmp/fact-edges-scored.json', JSON.stringify(out),'utf8');
