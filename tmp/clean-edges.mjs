import { DatabaseSync } from 'node:sqlite';
import { isTrivialReply } from '../core/tree/fact-key.mjs';
const db = new DatabaseSync('C:/Users/Lenovo/.dsh/soulweave/soul-memory.db');
const t = new Map(db.prepare('select id, text from summary').all().map(r=>[r.id, r.text]));
const rows = db.prepare('select a,b,cos,gram from fact_edge').all();
let phrase = 0, removed = 0, kept = 0;
const upd = db.prepare("update fact_edge set kind='phrase' where a=? and b=?");
const del = db.prepare('delete from fact_edge where a=? and b=?');
db.exec('BEGIN');
for (const r of rows) {
  const ta = t.get(r.a) || '', tb = t.get(r.b) || '';
  if (/^background job /i.test(ta) || /本组整理完成/.test(ta) || /本组整理完成/.test(tb)) { del.run(r.a, r.b); removed++; continue; }
  if (isTrivialReply(ta) || isTrivialReply(tb) || ta.length < 15 || tb.length < 15) { upd.run(r.a, r.b); phrase++; continue; }
  kept++;
}
db.exec('COMMIT');
console.log('kept same_fact', kept, 'marked phrase', phrase, 'removed', removed);
console.log('remaining', db.prepare('select count(*) c from fact_edge').get().c);
console.log('by kind', JSON.stringify(db.prepare('select kind, count(*) c from fact_edge group by kind').all()));
