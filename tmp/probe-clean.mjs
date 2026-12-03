import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync('C:/Users/Lenovo/.dsh/soulweave/soul-memory.db', { readOnly: true });
const q = (s, ...a) => db.prepare(s).all(...a);
const dupTexts = new Set(q(`select text from frag group by text having count(*)>1`).map(r=>r.text));
const polluted = new Set(q(`select s.id from summary s join frag f on f.id=s.primary_frag_id`).filter(s => {
  const f = q(`select text from frag where id=(select primary_frag_id from summary where id=?)`, s.id)[0];
  return f && dupTexts.has(f.text);
}).map(s=>s.id));
console.log('polluted summaries', polluted.size);
function graph(exclude, maxDf = 1e9) {
  const rows = q(`select l.kw_id, l.summary_id from kw_link l join kw k on k.id=l.kw_id where k.df>=2 and k.df<=${maxDf}`).filter(r => !exclude.has(r.summary_id));
  const byKw = new Map();
  for (const r of rows) { let a = byKw.get(r.kw_id); if (!a) byKw.set(r.kw_id, a = []); a.push(r.summary_id); }
  const parent = new Map();
  const find = (x) => { let p = parent.get(x); if (p === undefined) { parent.set(x, x); return x; } while (p !== x) { const pp = parent.get(p); parent.set(x, pp); x = pp; p = pp; } return x; };
  const uni = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb); };
  for (const arr of byKw.values()) for (let i = 1; i < arr.length; i++) uni(arr[0], arr[i]);
  const comp = new Map();
  for (const s of parent.keys()) { const r = find(s); comp.set(r, (comp.get(r) || 0) + 1); }
  const sizes = [...comp.values()].sort((a, b) => b - a);
  return { links: rows.length, components: sizes.length, top: sizes[0] || 0, top5: sizes.slice(0,5), nodes: sizes.reduce((a,b)=>a+b,0) };
}
const before = graph(new Set());
const after = graph(polluted);
console.log('BEFORE', JSON.stringify(before));
console.log('AFTER ', JSON.stringify(after));
// also compare top bridging terms after exclusion
console.log('--- top bridging terms AFTER exclusion ---');
const rows = q(`select k.term, k.df from kw_link l join kw k on k.id=l.kw_id`).filter(r=>true);
