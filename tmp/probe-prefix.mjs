import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync('C:/Users/Lenovo/.dsh/soulweave/soul-memory.db', { readOnly: true });
const q = (s, ...a) => db.prepare(s).all(...a);
const t = '记忆库在 .dsh-meow\\memory.db；';
const sums = q(`select id, text, primary_frag_id, sid, turn, zone from summary where text=? limit 6`, t);
console.log('exact-text rows', q(`select count(*) c from summary where text=?`, t)[0].c);
for (const s of sums) {
  console.log('\n--- summary', s.id, s.zone);
  const fr = q(`select text from frag where id=?`, s.primary_frag_id)[0];
  console.log('  frag:', (fr?.text || '(none)').replace(/\s+/g,' ').slice(0,120));
}
console.log('\n=== how many summaries contain the arrow format ===');
console.log('with →', q(`select count(*) c from summary where text like '%→%'`)[0].c);
console.log('of those, length median', (() => { const a = q(`select length(text) L from summary where text like '%→%'`).map(r=>r.L).sort((x,y)=>x-y); return a[Math.floor(a.length/2)]; })());
console.log('\n=== does arrow-prefix repeat across summaries? top prefixes ===');
for (const r of q(`select substr(text,1,instr(text,'→')-1) p, count(*) c from summary where text like '%→%' group by p having c>1 order by c desc limit 12`)) console.log(r.c, '|', r.p.replace(/\s+/g,' ').slice(0,60));
