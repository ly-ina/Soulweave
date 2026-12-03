import { DatabaseSync } from 'node:sqlite'
import { detectFactKey, hashText } from '../core/tree/fact-key.mjs'
import fs from 'node:fs'
const DB = 'C:\\Users\\Lenovo\\.dsh\\soulweave\\soul-memory.db'
const db = new DatabaseSync(DB, { readOnly: true })
const rows = db.prepare("SELECT id, text, primary_frag_id, created_at FROM summary").all()

function skeleton(t) {
  let s = String(t || '').trim()
  s = s.replace(/[A-Za-z]:\\[^\s，。；、)）]+/g, '$PATH')
  s = s.replace(/[\w.\\/-]+\.(mjs|js|ts|tsx|json|jsonl|md|db|ps1|py|html|css|svg|png|jpg|mp4)\b/gi, '$FILE')
  s = s.replace(/\b[0-9a-f]{8,}\b/gi, '$ID')
  s = s.replace(/\d+(\.\d+)+/g, '$N')
  s = s.replace(/\d+(\.\d+)?%?/g, '$N')
  s = s.replace(/\s+/g, ' ')
  return s
}

let excluded = 0
const groups = new Map()
for (const r of rows) {
  const fk = detectFactKey(r.text)
  if (!fk) { excluded++; continue }
  if (fk.kind === 'inject') { excluded++; continue }
  const sk = skeleton(r.text)
  if (sk.length < 6) { excluded++; continue }
  if (!groups.has(sk)) groups.set(sk, [])
  groups.get(sk).push({ id: r.id, text: r.text, frag: r.primary_frag_id, t: r.created_at, h: hashText(String(r.text).trim()) })
}

const multi = []
for (const [sk, v] of groups) {
  if (v.length < 2) continue
  const uniq = new Set(v.map(x => x.h))
  if (uniq.size < 2) continue        // 纯副本，不是边
  multi.push({ sk, v, uniq: uniq.size })
}
multi.sort((a, b) => b.v.length - a.v.length)

console.log('excluded:', excluded, 'groups:', groups.size, 'multi(真骨架,>=2种文本):', multi.length)
console.log('covered summaries:', multi.reduce((n, g) => n + g.v.length, 0))
console.log('covered frags:', new Set(multi.flatMap(g => g.v.map(x => x.frag))).size)

fs.writeFileSync(new URL('./skeleton-groups2.json', import.meta.url), JSON.stringify(multi, null, 1))
console.log('\n--- top 30 ---')
for (const g of multi.slice(0, 30)) {
  console.log(`\n[${g.v.length}/${g.uniq}] ${g.sk.slice(0, 80)}`)
  for (const it of g.v.slice(0, 3)) console.log('   -', String(it.text).slice(0, 78))
}
