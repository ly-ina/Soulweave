import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
const db = new DatabaseSync('C:/Users/Lenovo/.dsh/soulweave/soul-memory.db', { readOnly: true });
const EXT = /\.(md|mjs|cjs|js|ts|tsx|jsx|json|jsonl|py|ps1|sh|yml|yaml|db|txt|log|css|html|xml|toml|ini|csv|png|jpg|zst)$/i;
function shape(t) {
  const s = t.trim(); if (!s) return 'empty';
  if (/[\\/]/.test(s) || EXT.test(s)) return 'path';
  if (/^[a-zA-Z_][\w.-]*:/.test(s)) return 'tagged';
  if (/^[\x00-\x7F]+$/.test(s)) return /^[a-zA-Z0-9_.-]+$/.test(s) ? 'ascii-ident' : 'ascii-other';
  if (/^[\u4e00-\u9fff]+$/.test(s)) return s.length === 1 ? 'cjk-1' : (s.length <= 2 ? 'cjk-2' : 'cjk-3plus');
  if (/[\u4e00-\u9fff]/.test(s)) return 'mixed';
  return 'other';
}
const norm = (s) => (s || '').replace(/[^\u4e00-\u9fffA-Za-z0-9]/g, '').toLowerCase();
function bigrams(s) { const a = new Set(); for (let i = 0; i + 1 < s.length; i++) a.add(s.slice(i, i + 2)); return a; }
const kws = db.prepare(`select k.id, k.term from kw k where k.df=2`).all();
const groups = new Map();
for (const k of kws) {
  const sums = db.prepare(`select s.text from kw_link l join summary s on s.id=l.summary_id where l.kw_id=?`).all(k.id);
  if (sums.length !== 2) continue;
  const a = norm(sums[0].text), b = norm(sums[1].text);
  if (a.length < 4 || b.length < 4) continue;
  const ta = bigrams(a), tb = bigrams(b);
  const kwg = bigrams(norm(k.term));
  let inter = 0; for (const g of ta) { if (tb.has(g) && !kwg.has(g)) inter++; }
  const union = new Set([...ta, ...tb]);
  for (const g of kwg) { ta.delete(g); tb.delete(g); }
  const j = union.size ? inter / union.size : 0;
  const sh = shape(k.term);
  let o = groups.get(sh); if (!o) groups.set(sh, o = []);
  o.push({ j, term: k.term, a: sums[0].text, b: sums[1].text });
}
const q = (arr, p) => { const s = [...arr].sort((x, y) => x - y); return s[Math.floor(p * (s.length - 1))]; };
const lines = ['| shape | n | p25 | median | p75 | >=0.10 | >=0.25 |', '|---|---|---|---|---|---|---|'];
for (const [sh, arr] of [...groups.entries()].sort((a, b) => b[1].length - a[1].length)) {
  const js = arr.map(x => x.j);
  lines.push(`| ${sh} | ${arr.length} | ${q(js,.25).toFixed(3)} | ${q(js,.5).toFixed(3)} | ${q(js,.75).toFixed(3)} | ${(js.filter(x=>x>=.10).length/js.length*100).toFixed(0)}% | ${(js.filter(x=>x>=.25).length/js.length*100).toFixed(0)}% |`);
}
fs.writeFileSync('tmp/kw-edge-overlap.md', lines.join('\n'));
console.log(lines.join('\n'));
// dump samples for manual check: top and bottom within path + cjk-2
const dump = [];
for (const sh of ['path','tagged','ascii-ident','cjk-2','cjk-3plus']) {
  const arr = (groups.get(sh) || []).slice().sort((x,y)=>y.j-x.j);
  dump.push(`\n########## ${sh} HIGH ##########`);
  for (const x of arr.slice(0, 3)) dump.push(`[j=${x.j.toFixed(3)}] kw=${x.term}\n  A: ${x.a.replace(/\s+/g,' ').slice(0,100)}\n  B: ${x.b.replace(/\s+/g,' ').slice(0,100)}`);
  dump.push(`\n########## ${sh} LOW ##########`);
  for (const x of arr.slice(-3)) dump.push(`[j=${x.j.toFixed(3)}] kw=${x.term}\n  A: ${x.a.replace(/\s+/g,' ').slice(0,100)}\n  B: ${x.b.replace(/\s+/g,' ').slice(0,100)}`);
}
fs.writeFileSync('tmp/kw-edge-samples.md', dump.join('\n'));
console.log('\nsamples -> tmp/kw-edge-samples.md');
