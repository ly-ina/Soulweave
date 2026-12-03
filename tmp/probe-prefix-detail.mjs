import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync('C:/Users/Lenovo/.dsh/soulweave/soul-memory.db', { readOnly: true });
const q = (s, ...a) => db.prepare(s).all(...a);
for (const pre of ['魂织是人格层插件，路径', '记忆库在 .dsh-meow', 'vault 打不开是设计不是损坏']) {
  console.log('\n########', pre);
  const rows = q(`select text from summary where text like ?`, pre + '%');
  const uniq = new Map();
  for (const r of rows) { const k = r.text; uniq.set(k, (uniq.get(k)||0)+1); }
  console.log('rows', rows.length, 'distinct', uniq.size);
  for (const [t, c] of [...uniq.entries()].sort((a,b)=>b[1]-a[1]).slice(0, 10)) console.log(` x${c} | ${t.replace(/\s+/g,' ').slice(0,110)}`);
}
