import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { splitAnchor, normalizeFactText } from '../core/tree/fact-key.mjs';
const db = new DatabaseSync('C:/Users/Lenovo/.dsh/soulweave/soul-memory.db', { readOnly: true });
const t = new Map(db.prepare('select id, text from summary').all().map(r=>[r.id, r.text]));
const all = JSON.parse(fs.readFileSync('tmp/fact-candidates-filtered.json','utf8'));
let exact = 0, prefix = 0, neither = 0;
const exactPairs = [], prefixPairs = [];
for (const c of all) {
  const a = normalizeFactText(splitAnchor(t.get(c.a)).body);
  const b = normalizeFactText(splitAnchor(t.get(c.b)).body);
  if (a === b) { exact++; exactPairs.push(c); }
  else if (a.startsWith(b) || b.startsWith(a)) { prefix++; prefixPairs.push(c); }
  else neither++;
}
console.log('candidates', all.length, 'exact', exact, 'prefix', prefix, 'neither', neither);
fs.writeFileSync('tmp/pairs-exact.json', JSON.stringify(exactPairs), 'utf8');
fs.writeFileSync('tmp/pairs-prefix.json', JSON.stringify(prefixPairs), 'utf8');
fs.writeFileSync('tmp/pairs-neither.json', JSON.stringify(all.filter(c => {
  const a = normalizeFactText(splitAnchor(t.get(c.a)).body);
  const b = normalizeFactText(splitAnchor(t.get(c.b)).body);
  return !(a === b || a.startsWith(b) || b.startsWith(a));
})), 'utf8');
