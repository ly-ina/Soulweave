import fs from 'node:fs';
const cands = JSON.parse(fs.readFileSync(process.argv[3] || 'tmp/fact-candidates.json','utf8'));
const LIMIT = Number(process.argv[2] || 300);
const BATCH = 6;
const outPath = 'tmp/fact-judge.jsonl';
const done = new Set();
if (fs.existsSync(outPath)) for (const line of fs.readFileSync(outPath,'utf8').split('\n')) { if (!line.trim()) continue; try { const o = JSON.parse(line); done.add(o.a + '|' + o.b); } catch {} }
const todo = cands.filter(c => !done.has(c.a + '|' + c.b)).slice(0, LIMIT);
console.log('todo', todo.length, 'already', done.size);
const sys = '你是记忆库结构标注员。判断每对摘要是否在陈述【同一个事实】：同一件具体事/同一项决定/同一条规则的复述，措辞不同也算；同主题但细节不同不算；寒暄不算同一事实（除非内容完全相同）。只输出 JSON 数组：[{"i":1,"same":true|false,"why":"不超过12字"}]';
const t0 = Date.now();
let n = 0;
for (let s = 0; s < todo.length; s += BATCH) {
  const batch = todo.slice(s, s + BATCH);
  const body = batch.map((c, i) => `${i+1}. A: ${(c.ta||'').replace(/\s+/g,' ').slice(0,180)}\n   B: ${(c.tb||'').replace(/\s+/g,' ').slice(0,180)}`).join('\n');
  let msg = null;
  for (let attempt = 0; attempt < 2 && !msg; attempt++) {
    try {
      const resp = await fetch('http://127.0.0.1:11434/api/chat', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'qwen3:8b', stream: false, think: false, options: { temperature: 0 }, messages: [{ role: 'system', content: sys }, { role: 'user', content: body }] })
      });
      const j = await resp.json();
      const txt = (j.message?.content || '').trim();
      const m = txt.match(/\[[\s\S]*\]/);
      msg = m ? JSON.parse(m[0]) : null;
    } catch (e) { console.error('retry', e.message); }
  }
  if (!Array.isArray(msg)) { console.error('batch failed at', s); continue; }
  const lines = [];
  for (const item of msg) {
    const c = batch[(item.i || 0) - 1];
    if (!c) continue;
    lines.push(JSON.stringify({ a: c.a, b: c.b, cos: c.cos, same: !!item.same, why: String(item.why || '').slice(0,40) }));
  }
  fs.appendFileSync(outPath, lines.join('\n') + '\n');
  n += lines.length;
  if (s % 60 === 0) console.log(`progress ${s}/${todo.length} ${((Date.now()-t0)/1000).toFixed(0)}s`);
}
console.log('judged', n, 'in', ((Date.now()-t0)/1000).toFixed(1) + 's');
