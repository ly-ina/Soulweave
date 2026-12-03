import { DatabaseSync } from 'node:sqlite'
const DB = 'C:\\Users\\Lenovo\\.dsh\\soulweave\\soul-memory.db'
const db = new DatabaseSync(DB, { readOnly: true })

const cols = db.prepare("PRAGMA table_info(summary)").all().map(c => c.name)
console.log('summary cols:', cols.join(','))
const fcols = db.prepare("PRAGMA table_info(frag)").all().map(c => c.name)
console.log('frag cols:', fcols.join(','))

const rows = db.prepare("SELECT id, text, primary_frag_id FROM summary").all()
console.log('summary rows:', rows.length)

// 骨架化：数字/英文标识/路径 → 占位符
function skeleton(t) {
  let s = String(t || '').trim()
  s = s.replace(/[A-Za-z]:\\[^\s，。；、)）]+/g, '$PATH')
  s = s.replace(/[\w.\\/-]+\.(mjs|js|ts|tsx|json|jsonl|md|db|ps1|py|html|css|svg|png|jpg|mp4)\b/gi, '$FILE')
  s = s.replace(/[A-Za-z][A-Za-z0-9_.-]{1,}/g, '$EN')
  s = s.replace(/\d+(\.\d+)?%?/g, '$N')
  s = s.replace(/\s+/g, ' ')
  return s
}

const groups = new Map()
for (const r of rows) {
  const sk = skeleton(r.text)
  if (sk.length < 6) continue
  if (!groups.has(sk)) groups.set(sk, [])
  groups.get(sk).push({ id: r.id, text: r.text, frag: r.primary_frag_id })
}

const multi = [...groups.entries()].filter(([, v]) => v.length >= 2)
multi.sort((a, b) => b[1].length - a[1].length)
console.log('skeleton groups total:', groups.size, ' multi(>=2):', multi.length)
console.log('covered summaries:', multi.reduce((n, [, v]) => n + v.length, 0))

const out = []
for (const [sk, v] of multi) {
  out.push({ skeleton: sk, n: v.length, items: v })
}
const fs = await import('node:fs')
fs.writeFileSync(new URL('./skeleton-groups.json', import.meta.url), JSON.stringify(out, null, 1))
console.log('--- top 25 ---')
for (const g of multi.slice(0, 25)) {
  console.log(`\n[${g[1].length}] ${g[0].slice(0, 90)}`)
  for (const it of g[1].slice(0, 3)) console.log('   -', String(it.text).slice(0, 80))
}
