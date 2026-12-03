import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync('C:/Users/Lenovo/.dsh/soulweave/soul-memory.db', { readOnly: true });
const q = (s, ...a) => db.prepare(s).all(...a);
// edges: kw -> summaries, only df>=2 kw
const rows = q(`select l.kw_id, l.summary_id from kw_link l join kw k on k.id=l.kw_id where k.df>=2`);
console.log('links on bridging kws', rows.length);
const byKw = new Map();
for (const r of rows) { let a = byKw.get(r.kw_id); if (!a) byKw.set(r.kw_id, a = []); a.push(r.summary_id); }
// union-find over summaries
const parent = new Map();
const find = (x) => { let p = parent.get(x); if (p === undefined) { parent.set(x, x); return x; } while (p !== x) { const pp = parent.get(p); parent.set(x, pp); x = pp; p = pp; } return x; };
const uni = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb); };
for (const arr of byKw.values()) for (let i = 1; i < arr.length; i++) uni(arr[0], arr[i]);
const comp = new Map();
for (const s of parent.keys()) { const r = find(s); comp.set(r, (comp.get(r) || 0) + 1); }
const sizes = [...comp.values()].sort((a, b) => b - a);
console.log('components', sizes.length);
console.log('top sizes', sizes.slice(0, 15).join(','));
console.log('singletons', sizes.filter(s => s === 1).length);
const totalSummaries = db.prepare('select count(*) c from summary').get().c;
console.log('summaries', totalSummaries, 'in graph', [...comp.values()].reduce((a,b)=>a+b,0));
// how many summaries have zero bridging kw
const all = new Set(q(`select id from summary`).map(r => r.id));
const inGraph = new Set(parent.keys());
let orphan = 0; for (const id of all) if (!inGraph.has(id)) orphan++;
console.log('orphans (no bridging kw)', orphan);
