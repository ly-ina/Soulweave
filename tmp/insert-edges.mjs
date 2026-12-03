import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
const db = new DatabaseSync('C:/Users/Lenovo/.dsh/soulweave/soul-memory.db');
const scored = JSON.parse(fs.readFileSync('tmp/fact-edges-scored.json','utf8'));
const both = scored.filter(o => o.cos >= 0.88 && o.j >= 0.5);
const frag = new Map(db.prepare('select id, primary_frag_id from summary').all().map(r=>[r.id, r.primary_frag_id]));
const ins = db.prepare('insert or ignore into fact_edge (a,b,kind,why,cos,gram,a_frag,b_frag,created_at) values (?,?,?,?,?,?,?,?,?)');
const now = Date.now();
let n = 0;
db.exec('BEGIN');
for (const o of both) { const r = ins.run(o.a, o.b, 'same_fact', o.why || '', o.cos, o.j, frag.get(o.a) || null, frag.get(o.b) || null, now); n += r.changes; }
db.exec('COMMIT');
console.log('inserted', n, 'of', both.length);
console.log('total edges', db.prepare('select count(*) c from fact_edge').get().c);
// verify: components over fact_edge
const rows = db.prepare('select a,b from fact_edge').all();
const parent = new Map();
const find = (x) => { let p = parent.get(x); if (p === undefined) { parent.set(x, x); return x; } while (p !== x) { const pp = parent.get(p); parent.set(x, pp); x = pp; p = pp; } return x; };
const uni = (a,b) => { const ra=find(a), rb=find(b); if (ra!==rb) parent.set(ra,rb); };
for (const r of rows) uni(r.a, r.b);
const comp = new Map(); for (const s of parent.keys()) { const r = find(s); comp.set(r,(comp.get(r)||0)+1); }
const sizes = [...comp.values()].sort((a,b)=>b-a);
console.log('components', sizes.length, 'top', sizes.slice(0,10).join(','), 'nodes', sizes.reduce((a,b)=>a+b,0));
