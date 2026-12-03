// 回归：在场权重只影响「先想到谁」，不改变词图分，也不改对错。
import './../io-node.mjs'
import './../storage/node-sqlite.mjs'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { searchSummaries } from './../core/tree/retrieve.mjs'

const dir = mkdtempSync(join(tmpdir(), 'soul-presence-'))
let failed = 0
const expect = (name, ok, detail = '') => {
  if (ok) console.log('PASS', name)
  else { failed += 1; console.log('FAIL', name, detail) }
}

try {
  const dbPath = join(dir, 'memory.db')
  const db = new DatabaseSync(dbPath)
  db.exec(`
    CREATE TABLE summary (id TEXT PRIMARY KEY, sid TEXT, turn INTEGER, zone TEXT, layer TEXT, text TEXT, t INTEGER);
    CREATE TABLE kw (id INTEGER PRIMARY KEY, term TEXT, scene TEXT DEFAULT '', df INTEGER DEFAULT 0, UNIQUE(term, scene));
    CREATE TABLE kw_link (summary_id TEXT, kw_id INTEGER, tf INTEGER DEFAULT 1, weight REAL DEFAULT 0, PRIMARY KEY (summary_id, kw_id));
  `)
  const now = Date.now()
  const day = 86400000
  const ins = db.prepare('INSERT INTO summary VALUES (?,?,?,?,?,?,?)')
  ins.run('old', 'session-old', 1, 'work', 'search', '旧项目的插件做法', now - 365 * day)
  ins.run('new', 'session-new', 2, 'work', 'search', '当前项目的插件做法', now - 1 * day)
  ins.run('same', 'session-new', 3, 'work', 'search', '同一会话里更早的插件讨论', now - 400 * day)
  db.prepare("INSERT INTO kw(id,term,scene,df) VALUES (1,'插件','',3)").run()
  for (const sid of ['old', 'new', 'same']) {
    db.prepare('INSERT INTO kw_link VALUES (?,?,?,?)').run(sid, 1, 1, 1)
  }

  const tok = { tokenize: () => ['插件'] }
  const plain = searchSummaries(db, '插件', { limit: 3, expand: 0, tokenizer: tok, presence: false })
  expect('关掉在场权重时保持词图顺序', plain[0]?.summary?.id === 'old', plain.map((h) => h.summary.id).join(','))

  const ranked = searchSummaries(db, '插件', { limit: 3, expand: 0, tokenizer: tok })
  expect('近期摘要排到前面', ranked[0]?.summary?.id === 'new', ranked.map((h) => h.summary.id).join(','))
  expect('每个候选带 presence 诊断', ranked.every((h) => typeof h.presence === 'number'), JSON.stringify(ranked.map((h) => h.presence)))
  expect('同一最近会话有额外在场分', ranked.find((h) => h.summary.id === 'same')?.presence > 0, JSON.stringify(ranked.map((h) => [h.summary.id, h.presence])))

  const projectRanked = searchSummaries(db, '插件', {
    limit: 3,
    expand: 0,
    tokenizer: tok,
    presence: { projectTerms: ['旧项目'], projectWeight: 2 },
  })
  expect('命中在场项目的摘要压过时间', projectRanked[0]?.summary?.id === 'old', projectRanked.map((h) => [h.summary.id, h.presence]).join(','))

  db.close()
} finally {
  rmSync(dir, { recursive: true, force: true })
}

if (failed) process.exit(1)
console.log('\n在场权重 5/5 通过')
