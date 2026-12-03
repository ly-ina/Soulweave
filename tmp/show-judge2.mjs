import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync('C:/Users/Lenovo/.dsh/soulweave/soul-memory.db', { readOnly: true });
const t = new Map(db.prepare('select id, text from summary').all().map(r=>[r.id, r.text]));
const rows = fs.readFileSync('tmp/fact-judge.jsonl','utf8').split('\n').filter(Boolean).map(l=>JSON.parse(l));
const same = rows.filter(r=>r.same);
console.log('same=true', same.length, '/', rows.length);
for (const r of same.slice(0, 16)) console.log(`cos=${r.cos} [${r.why}]\n  A: ${(t.get(r.a)||'').replace(/\s+/g,' ').slice(0,95)}\n  B: ${(t.get(r.b)||'').replace(/\s+/g,' ').slice(0,95)}`);
