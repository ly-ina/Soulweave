import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync('C:/Users/Lenovo/.dsh/soulweave/soul-memory.db', { readOnly: true });
const q = (s, ...a) => db.prepare(s).all(...a);
const kws = q(`select id, term from kw where df=2 order by random() limit 10`);
for (const k of kws) {
  const sums = q(`select s.id, s.text from kw_link l join summary s on s.id=l.summary_id where l.kw_id=?`, k.id);
  console.log('\n=== kw:', k.term, '===');
  for (const s of sums) console.log('  -', (s.text || '').replace(/\s+/g,' ').slice(0, 110));
}
