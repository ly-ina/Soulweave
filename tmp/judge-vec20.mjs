import fs from 'node:fs';
const items = JSON.parse(fs.readFileSync('tmp/fact-cand-vec20.json','utf8'));
const sys = '你是记忆库的结构标注员。判断两条摘要是否在陈述【同一个事实】。同一事实=同一件具体事/同一项决定/同一条规则的复述，措辞不同也算；只是同主题但说的是不同的事，不算；一条是另一条的补充细节但主题相同，算不算同一事实？不算，只有指向同一个可复述结论才算。只输出 JSON：{"same":true|false,"why":"不超过20字"}';
const out = [];
for (let i = 0; i < items.length; i++) {
  const it = items[i];
  const resp = await fetch('http://127.0.0.1:11434/api/chat', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'qwen3:8b', stream: false, think: false, options: { temperature: 0 }, messages: [{ role: 'system', content: sys }, { role: 'user', content: `A: ${it.a}\n\nB: ${it.b}` }] })
  });
  const j = await resp.json();
  const txt = (j.message?.content || '').trim();
  let parsed = null; try { parsed = JSON.parse(txt.match(/\{[\s\S]*\}/)?.[0] || ''); } catch {}
  out.push({ ...it, parsed });
  console.log(`#${i+1} cos=${it.cos} same=${parsed?.same} why=${parsed?.why}`);
  console.log(`   A: ${(it.a||'').replace(/\s+/g,' ').slice(0,85)}`);
  console.log(`   B: ${(it.b||'').replace(/\s+/g,' ').slice(0,85)}`);
}
fs.writeFileSync('tmp/fact-judge-vec20.json', JSON.stringify(out, null, 2), 'utf8');
