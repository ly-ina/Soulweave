import fs from 'node:fs';
const rows = fs.readFileSync('tmp/fact-judge.jsonl','utf8').split('\n').filter(Boolean).map(l=>JSON.parse(l));
console.log('judged', rows.length, 'same', rows.filter(r=>r.same).length, '=', (rows.filter(r=>r.same).length/rows.length*100).toFixed(1)+'%');
console.log('--- same=true samples ---');
for (const r of rows.filter(r=>r.same).slice(0, 20)) console.log(`cos=${r.cos} why=${r.why}\n  A: ${r.a.slice(-70)}\n  B: ${r.b.slice(-70)}`);
