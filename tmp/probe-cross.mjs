import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync('C:/Users/Lenovo/.dsh/soulweave/soul-memory.db', { readOnly: true });
const q = (s, ...a) => db.prepare(s).all(...a);
const rows = q(`select text, count(*) c, count(distinct sid) ns from frag group by text having c>1 order by ns desc, c desc`);
console.log('repeat texts', rows.length);
const byNs = {};
for (const r of rows) { const k = r.ns >= 10 ? '10+' : r.ns >= 5 ? '5-9' : r.ns >= 3 ? '3-4' : r.ns === 2 ? '2' : '1'; byNs[k] = (byNs[k] || 0) + 1; }
console.log('distinct-sid distribution', JSON.stringify(byNs));
console.log('--- cross-session repeats (ns>=3, len>=25) ---');
const cross = rows.filter(r => r.ns >= 3 && r.text.length >= 25);
console.log('count', cross.length);
for (const r of cross.slice(0, 25)) console.log(`c=${r.c} sid=${r.ns} len=${r.text.length} | ${r.text.replace(/\s+/g,' ').slice(0,85)}`);
