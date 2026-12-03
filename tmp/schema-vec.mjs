import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync('C:/Users/Lenovo/.dsh/soulweave/soul-memory.db', { readOnly: true });
console.log(db.prepare("select sql from sqlite_master where name='summary_vec'").get()?.sql);
const r = db.prepare('select * from summary_vec limit 2').all();
for (const x of r) { const o = { ...x }; if (o.vec) o.vec = `blob(${o.vec.length})`; console.log(JSON.stringify(o)); }
console.log('count', db.prepare('select count(*) c from summary_vec').get().c);
console.log('models', db.prepare('select model, dim, count(*) c from summary_vec group by model, dim').all());
