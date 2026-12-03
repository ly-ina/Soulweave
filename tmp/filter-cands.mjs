import fs from 'node:fs';
import { detectFactKey } from '../core/tree/fact-key.mjs';
const cands = JSON.parse(fs.readFileSync('tmp/fact-candidates.json','utf8'));
let keep = 0, drop = 0;
const kept = [];
for (const c of cands) {
  const ka = detectFactKey(c.ta), kb = detectFactKey(c.tb);
  if (!ka || !kb) { drop++; continue; }
  if (ka.kind === 'inject' || kb.kind === 'inject') { drop++; continue; }
  // same key => already merged by fact-key, skip
  if (ka.key === kb.key) { drop++; continue; }
  keep++; kept.push(c);
}
console.log('candidates', cands.length, 'keep', keep, 'drop', drop);
fs.writeFileSync('tmp/fact-candidates-filtered.json', JSON.stringify(kept), 'utf8');
console.log('written tmp/fact-candidates-filtered.json');
