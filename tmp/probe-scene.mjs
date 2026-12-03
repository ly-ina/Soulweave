import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync('C:/Users/Lenovo/.dsh/soulweave/soul-memory.db', { readOnly: true });
const q = (s, ...a) => db.prepare(s).all(...a);
console.log('--- scenes ---');
for (const r of q(`select scene, count(*) c, sum(df) s from kw group by scene order by c desc limit 25`)) console.log(r.c, r.s, '|', r.scene || '(empty)');
console.log('--- distinct scene count per term ---');
for (const r of q(`select n, count(*) c from (select term, count(*) n from kw group by term) group by n order by n`)) console.log('scenes/term', r.n, '->', r.c);
console.log('--- same term multiple scenes ---');
for (const r of q(`select term, scene, df from kw where term in ('小汐','记忆','喜欢') order by term, df desc`)) console.log(r.term, '|', r.scene || '(empty)', '|', r.df);
