import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync('C:/Users/Lenovo/.dsh/soulweave/soul-memory.db', { readOnly: true });
const q = (s, ...a) => db.prepare(s).all(...a);
function comps(maxDf) {
  const rows = q(`select l.kw_id, l.summary_id from kw_link l join kw k on k.id=l.kw_id where k.df>=2 and k.df<=${maxDf}`);
  const byKw = new Map();
  for (const r of rows) { let a = byKw.get(r.kw_id); if (!a) byKw.set(r.kw_id, a = []); a.push(r.summary_id); }
  const parent = new Map();
  const find = (x) => { let p = parent.get(x); if (p === undefined) { parent.set(x, x); return x; } while (p !== x) { const pp = parent.get(p); parent.set(x, pp); x = pp; p = pp; } return x; };
  const uni = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb); };
  for (const arr of byKw.values()) for (let i = 1; i < arr.length; i++) uni(arr[0], arr[i]);
  const comp = new Map();
  for (const s of parent.keys()) { const r = find(s); comp.set(r, (comp.get(r) || 0) + 1); }
  const sizes = [...comp.values()].sort((a, b) => b - a);
  const total = db.prepare('select count(*) c from summary').get().c;
  console.log(`maxDf=${maxDf} links=${rows.length} components=${sizes.length} top=${sizes.slice(0,5).join(',')} inGraph=${sizes.reduce((a,b)=>a+b,0)}/${total}`);
}
for (const m of [100000, 100, 20, 5, 3, 2]) comps(m);
// how much of the graph is glued by just the top 5 terms
console.log('--- top bridging terms (df>=2) ---');
for (const r of q(`select k.term, k.df, count(*) links from kw_link l join kw k on k.id=l.kw_id where k.df>=2 group by k.id order by k.df desc limit 12`)) console.log(r.df, r.links, '|', r.term);
