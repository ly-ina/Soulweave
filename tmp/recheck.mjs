import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { detectFactKey } from '../core/tree/fact-key.mjs';
const db = new DatabaseSync('C:/Users/Lenovo/.dsh/soulweave/soul-memory.db', { readOnly: true });
const t = new Map(db.prepare('select id, text from summary').all().map(r=>[r.id, r.text]));
const rows = JSON.parse(fs.readFileSync('tmp/fact-judge-single-unique.json','utf8')).filter(r=>r.same);
let kept = 0, dropped = 0;
const keptRows = [];
for (const r of rows) {
  const ka = detectFactKey(t.get(r.a)), kb = detectFactKey(t.get(r.b));
  if (!ka || !kb || ka.kind === 'inject' || kb.kind === 'inject') { dropped++; continue; }
  keptRows.push(r); kept++;
}
console.log('same=true', rows.length, 'after fact-key filter', kept, 'dropped', dropped);
for (const th of [0.82, 0.86, 0.88, 0.90]) {
  const sub = keptRows.filter(r=>r.cos>=th);
  console.log(`cos>=${th}: ${sub.length}`);
}
fs.writeFileSync('tmp/fact-edges-candidate.json', JSON.stringify(keptRows),'utf8');
