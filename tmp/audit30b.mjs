import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync('C:/Users/Lenovo/.dsh/soulweave/soul-memory.db', { readOnly: true });
const t = new Map(db.prepare('select id, text from summary').all().map(r=>[r.id, r.text]));
const rows = JSON.parse(fs.readFileSync('tmp/fact-judge-single-unique.json','utf8')).filter(r=>r.same);
let seed = 777; const rnd = () => (seed=(seed*1103515245+12345)&0x7fffffff)/0x7fffffff;
const buckets = [[0.82,0.86],[0.86,0.90],[0.90,0.93],[0.93,0.96],[0.96,1.0]];
let i=0;
for (const [lo,hi] of buckets) {
  const b = rows.filter(r=>r.cos>=lo&&r.cos<hi);
  for (let k=0;k<6&&b.length;k++) {
    const r = b.splice(Math.floor(rnd()*b.length),1)[0]; i++;
    console.log(`\n#${i} cos=${r.cos} [${r.why}]\n  A: ${(t.get(r.a)||'').replace(/\s+/g,' ').slice(0,115)}\n  B: ${(t.get(r.b)||'').replace(/\s+/g,' ').slice(0,115)}`);
  }
}
