import fs from 'node:fs';
const cands = JSON.parse(fs.readFileSync(process.argv[3] || 'tmp/pairs-neither.json','utf8'));
const LIMIT = Number(process.argv[2] || 200);
const CONC = Number(process.argv[4] || 4);
const outPath = process.argv[5] || 'tmp/fact-judge-single.jsonl';
const done = new Set();
if (fs.existsSync(outPath)) for (const line of fs.readFileSync(outPath,'utf8').split('\n')) { if (!line.trim()) continue; try { const o = JSON.parse(line); done.add(o.a+'|'+o.b); } catch {} }
const todo = cands.filter(c => !done.has(c.a+'|'+c.b)).slice(0, LIMIT);
console.log('todo', todo.length, 'already', done.size, 'conc', CONC);
const sys = '你是记忆库结构标注员。判断两条摘要是否在陈述【同一个事实】：同一件具体事、同一项决定、同一条规则的复述；措辞不同但指向同一个可复述结论，算；同主题但细节/数字/阶段不同，不算；寒暄不算。只输出 JSON：{"same":true|false,"why":"不超过15字"}';
const t0 = Date.now();
let n = 0, cursor = 0;
async function worker() {
  while (true) {
    const idx = cursor++;
    if (idx >= todo.length) return;
    const c = todo[idx];
    let parsed = null;
    for (let attempt = 0; attempt < 2 && !parsed; attempt++) {
      try {
        const resp = await fetch('http://127.0.0.1:11434/api/chat', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ model: 'qwen3:8b', stream: false, think: false, options: { temperature: 0 }, messages: [{ role: 'system', content: sys }, { role: 'user', content: `A: ${c.ta.replace(/\s+/g,' ').slice(0,400)}\n\nB: ${c.tb.replace(/\s+/g,' ').slice(0,400)}` }] })
        });
        const j = await resp.json();
        const txt = (j.message?.content || '').trim();
        parsed = JSON.parse(txt.match(/\{[\s\S]*\}/)?.[0] || '');
      } catch {}
    }
    if (!parsed) continue;
    fs.appendFileSync(outPath, JSON.stringify({ a: c.a, b: c.b, cos: c.cos, same: !!parsed.same, why: String(parsed.why||'').slice(0,40) }) + '\n');
    n++;
    if (n % 40 === 0) console.log(`done ${n} ${((Date.now()-t0)/1000).toFixed(0)}s`);
  }
}
await Promise.all(Array.from({length: CONC}, worker));
console.log('judged', n, 'in', ((Date.now()-t0)/1000).toFixed(1)+'s');
