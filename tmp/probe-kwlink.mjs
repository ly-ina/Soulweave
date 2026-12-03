import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync('C:/Users/Lenovo/.dsh/soulweave/soul-memory.db', { readOnly: true });
const rows = db.prepare("select name,sql from sqlite_master where type='table' and name like '%kw%'").all();
for (const r of rows) console.log(r.name, '::', r.sql);
console.log('---sample---');
for (const r of db.prepare('select * from kw_link limit 5').all()) console.log(JSON.stringify(r));
console.log('---count---', db.prepare('select count(*) c from kw_link').get().c);
