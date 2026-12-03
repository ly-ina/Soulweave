import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync('C:/Users/Lenovo/.dsh/soulweave/soul-memory.db', { readOnly: true });
const t = new Map(db.prepare('select id, text from summary').all().map(r=>[r.id, r.text]));
const rows = fs.readFileSync('tmp/fact-judge-single.jsonl','utf8').split('\n').filter(Boolean).map(l=>JSON.parse(l));
for (const r of rows) console.log(`cos=${r.cos} same=${r.same} [${r.why}]\n  A: ${(t.get(r.a)||'').replace(/\s+/g,' ').slice(0,100)}\n  B: ${(t.get(r.b)||'').replace(/\s+/g,' ').slice(0,100)}`);
