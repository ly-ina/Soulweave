import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync('C:/Users/Lenovo/.dsh/soulweave/soul-memory.db', { readOnly: true });
const q = (s, ...a) => db.prepare(s).all(...a);
const all = q(`select id, text, length(text) L, primary_frag_id pf, zone from summary`);
console.log('total', all.length);
const buckets = [[0,5],[6,10],[11,20],[21,40],[41,80],[81,150],[151,300],[301,99999]];
for (const [a,b] of buckets) console.log(`${a}-${b}`, all.filter(r=>r.L>=a&&r.L<=b).length);
console.log('--- length percentiles ---');
const Ls = all.map(r=>r.L).sort((a,b)=>a-b);
for (const p of [.1,.25,.5,.75,.9,.95,.99]) console.log(p, Ls[Math.floor(p*(Ls.length-1))]);
console.log('--- non-trivial (>=15 chars) ---');
const nontrivial = all.filter(r => r.L >= 15);
console.log('count', nontrivial.length);
console.log('with primary_frag', nontrivial.filter(r=>r.pf).length);
console.log('--- by zone ---');
const m = new Map(); for (const r of nontrivial) m.set(r.zone, (m.get(r.zone)||0)+1);
console.log([...m.entries()].sort((a,b)=>b[1]-a[1]).map(([k,v])=>k+':'+v).join(' '));
// candidate pairs sharing a rare kw (df<=5), restricted to non-trivial
console.log('--- candidate pair volume (rare kw df<=5) ---');
const rows = q(`select l.kw_id, l.summary_id from kw_link l join kw k on k.id=l.kw_id join summary s on s.id=l.summary_id where k.df>=2 and k.df<=5 and length(s.text)>=15`);
const byKw = new Map();
for (const r of rows) { let a = byKw.get(r.kw_id); if (!a) byKw.set(r.kw_id, a = []); a.push(r.summary_id); }
let pairs = 0; const uniq = new Set();
for (const arr of byKw.values()) { for (let i=0;i<arr.length;i++) for (let j=i+1;j<arr.length;j++) { pairs++; const k = arr[i]<arr[j]?arr[i]+'|'+arr[j]:arr[j]+'|'+arr[i]; uniq.add(k); } }
console.log('raw pairs', pairs, 'unique pairs', uniq.size);
console.log('new links on rare kws', rows.length);
