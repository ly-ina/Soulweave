import { DatabaseSync } from 'node:sqlite';
import { detectFactKey, isTrivialReply } from '../core/tree/fact-key.mjs';
const db = new DatabaseSync('C:/Users/Lenovo/.dsh/soulweave/soul-memory.db', { readOnly: true });
const t = new Map(db.prepare('select id, text from summary').all().map(r=>[r.id, r.text]));
const rows = db.prepare('select a,b,cos,gram from fact_edge').all();
let trivial = 0, substantive = 0;
const sub = [];
for (const r of rows) {
  const ta = t.get(r.a) || '', tb = t.get(r.b) || '';
  if (isTrivialReply(ta) || isTrivialReply(tb) || ta.length < 15 || tb.length < 15) { trivial++; continue; }
  substantive++; sub.push(r);
}
console.log('edges', rows.length, 'trivial/short', trivial, 'substantive', substantive);
for (const r of sub) console.log(`cos=${r.cos} gram=${r.gram}\n  A: ${(t.get(r.a)||'').slice(0,95)}\n  B: ${(t.get(r.b)||'').slice(0,95)}`);
