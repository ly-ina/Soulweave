import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
const db = new DatabaseSync('C:/Users/Lenovo/.dsh/soulweave/soul-memory.db', { readOnly: true });
const q = (s, ...a) => db.prepare(s).all(...a);
const rows = q(`select l.kw_id, l.summary_id, k.term from kw_link l join kw k on k.id=l.kw_id join summary s on s.id=l.summary_id where k.df>=2 and k.df<=5 and length(s.text)>=15`);
const byKw = new Map();
for (const r of rows) { let a = byKw.get(r.kw_id); if (!a) byKw.set(r.kw_id, a = { term: r.term, ids: [] }); a.ids.push(r.summary_id); }
// deterministic shuffle
let seed = 20261130;
const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
const groups = [...byKw.values()].filter(g => g.ids.length >= 2);
for (let i = groups.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [groups[i], groups[j]] = [groups[j], groups[i]]; }
const pick = groups.slice(0, 20);
const textOf = new Map(q(`select id, text from summary`).map(r => [r.id, r.text]));
const items = pick.map((g, i) => {
  // take two distinct summaries
  const ids = [...new Set(g.ids)];
  return { i: i + 1, term: g.term, a: textOf.get(ids[0]), b: textOf.get(ids[1]) };
});
const sys = '你是记忆库的结构标注员。判断两条摘要是否在陈述【同一个事实】。同一事实=同一件具体事/同一项决定/同一条规则的复述，措辞不同也算；只是提到同一个词但说的是不同的事，不算；同主题但细节不同，不算。只输出 JSON：{"same":true|false,"why":"不超过20字"}';
const out = [];
for (const it of items) {
  const user = `A: ${it.a}\n\nB: ${it.b}`;
  const resp = await fetch('http://127.0.0.1:11434/api/chat', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'qwen3:8b', stream: false, think: false, options: { temperature: 0 }, messages: [{ role: 'system', content: sys }, { role: 'user', content: user }] })
  });
  const j = await resp.json();
  let txt = (j.message?.content || '').trim();
  let parsed = null;
  try { parsed = JSON.parse(txt.match(/\{[\s\S]*\}/)?.[0] || ''); } catch {}
  out.push({ ...it, raw: txt.slice(0, 200), parsed });
  console.log(`#${it.i} kw=${it.term} same=${parsed?.same} why=${parsed?.why}`);
  console.log(`   A: ${(it.a||'').replace(/\s+/g,' ').slice(0,80)}`);
  console.log(`   B: ${(it.b||'').replace(/\s+/g,' ').slice(0,80)}`);
}
fs.writeFileSync('tmp/fact-judge-20.json', JSON.stringify(out, null, 2));
