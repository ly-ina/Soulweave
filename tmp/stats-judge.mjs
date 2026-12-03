import fs from 'node:fs';
const rows = fs.readFileSync('tmp/fact-judge.jsonl','utf8').split('\n').filter(Boolean).map(l=>JSON.parse(l));
const uniq = new Map(); for (const r of rows) uniq.set(r.a+'|'+r.b, r);
const all = [...uniq.values()];
const same = all.filter(r=>r.same);
console.log('unique judged', all.length, 'same', same.length, (same.length/all.length*100).toFixed(1)+'%');
const buckets = [[0.82,0.86],[0.86,0.90],[0.90,0.93],[0.93,0.96],[0.96,1.0]];
for (const [lo,hi] of buckets) {
  const b = all.filter(r=>r.cos>=lo&&r.cos<hi);
  const s = b.filter(r=>r.same);
  console.log(`cos ${lo}-${hi}: n=${b.length} same=${s.length} (${b.length?(s.length/b.length*100).toFixed(0):0}%)`);
}
fs.writeFileSync('tmp/fact-judge-unique.json', JSON.stringify(all), 'utf8');
