import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync('C:/Users/Lenovo/.dsh/soulweave/soul-memory.db', { readOnly: true });
const t = new Map(db.prepare('select id, text from summary').all().map(r=>[r.id, r.text]));
const rows = db.prepare('select a,b,cos,gram,why from fact_edge').all();
const parent = new Map();
const find = (x) => { let p = parent.get(x); if (p === undefined) { parent.set(x, x); return x; } while (p !== x) { const pp = parent.get(p); parent.set(x, pp); x = pp; p = pp; } return x; };
for (const r of rows) { const ra=find(r.a), rb=find(r.b); if (ra!==rb) parent.set(ra,rb); }
const comp = new Map(); for (const s of parent.keys()) { const r = find(s); if (!comp.has(r)) comp.set(r, []); comp.get(r).push(s); }
const big = [...comp.values()].sort((a,b)=>b.length-a.length).slice(0,4);
for (const c of big) {
  console.log('\n===== component size', c.length, '=====');
  for (const id of c.slice(0,6)) console.log(' -', (t.get(id)||'').replace(/\s+/g,' ').slice(0,105));
}
