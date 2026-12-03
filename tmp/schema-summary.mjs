import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync('C:/Users/Lenovo/.dsh/soulweave/soul-memory.db', { readOnly: true });
console.log(db.prepare("select sql from sqlite_master where name='summary'").get().sql);
console.log('--- indexes ---');
for (const r of db.prepare("select name,sql from sqlite_master where type='index' and tbl_name='summary'").all()) console.log(r.name, r.sql);
