import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync('C:/Users/Lenovo/.dsh/soulweave/soul-memory.db', { readOnly: true });
const q = (s, ...a) => db.prepare(s).all(...a);
console.log('--- same primary_frag_id ---');
const pf = q(`select primary_frag_id, count(*) c from summary where primary_frag_id is not null and primary_frag_id<>'' group by primary_frag_id having c>1 order by c desc limit 10`);
for (const r of pf) console.log(r.c, r.primary_frag_id);
console.log('groups', q(`select count(*) c from (select primary_frag_id from summary where primary_frag_id is not null and primary_frag_id<>'' group by primary_frag_id having count(*)>1)`)[0].c);
console.log('--- duplicate text: same frag or not? ---');
const groups = q(`select text, count(*) c, group_concat(coalesce(primary_frag_id,'(null)')) f from summary where text is not null and length(trim(text))>0 group by text having c>1 order by c desc limit 12`);
for (const r of groups) {
  const fs = r.f.split(',');
  const uniq = new Set(fs);
  console.log(`c=${r.c} uniqFrag=${uniq.size} | ${(r.text||'').replace(/\s+/g,' ').slice(0,50)}`);
}
// overall: for all duplicate-text groups, how many have all-same frag?
const all = q(`select text, count(*) c, count(distinct primary_frag_id) uf from summary where text is not null and length(trim(text))>0 group by text having c>1`);
let same = 0, diff = 0;
for (const r of all) { if (r.uf === 1) same++; else diff++; }
console.log('dup groups all-same-frag', same, 'multi-frag', diff);
