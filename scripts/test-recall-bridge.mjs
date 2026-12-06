// 回归：运行时召回桥现在只由词图 + 摘要正文覆盖决定；没有任何命题/房间依赖。
// 2026-12-03：命题门从运行时移除（A/B 无收益），这个测试故意**不建** prop_claim 表。
import './../io-node.mjs'
import './../storage/node-sqlite.mjs'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { searchMatrixRecall } from './../core/tree/recall-bridge.mjs'

const dir = mkdtempSync(join(tmpdir(), 'soul-recall-'))
const dbPath = join(dir, 'memory.db')
const db = new DatabaseSync(dbPath)
db.exec(`
  CREATE TABLE frag (id TEXT PRIMARY KEY, sid TEXT, seq INTEGER, idx INTEGER, role TEXT, t INTEGER, len INTEGER, text TEXT);
  CREATE TABLE sent (sent_id TEXT PRIMARY KEY, frag_id TEXT, off INTEGER, len INTEGER);
  CREATE TABLE summary (id TEXT PRIMARY KEY, sid TEXT, turn INTEGER, zone TEXT, layer TEXT, text TEXT, t INTEGER, primary_frag_id TEXT);
  CREATE TABLE frag_summary (frag_id TEXT, summary_id TEXT, PRIMARY KEY (frag_id, summary_id));
  CREATE TABLE kw (id INTEGER PRIMARY KEY, term TEXT, scene TEXT DEFAULT '', df INTEGER DEFAULT 0, UNIQUE(term, scene));
  CREATE TABLE kw_link (summary_id TEXT, kw_id INTEGER, tf INTEGER DEFAULT 1, weight REAL DEFAULT 0, PRIMARY KEY (summary_id, kw_id));
`)
db.prepare('INSERT INTO frag VALUES (?,?,?,?,?,?,?,?)').run('f1', 's1', 1, 0, 'user', 0, 22, '先看日志再改代码，再提交。')
db.prepare('INSERT INTO sent VALUES (?,?,?,?)').run('sent1', 'f1', 0, 12)
db.prepare('INSERT INTO summary VALUES (?,?,?,?,?,?,?,?)').run('sum1', 's1', 1, 'work', 'search', '先看日志再改代码', 0, 'f1')
db.prepare('INSERT INTO frag_summary VALUES (?,?)').run('f1', 'sum1')
db.prepare('INSERT INTO kw VALUES (?,?,?,?)').run(1, '日志', '', 3)
db.prepare('INSERT INTO kw VALUES (?,?,?,?)').run(2, '代码', '', 3)
db.prepare('INSERT INTO kw VALUES (?,?,?,?)').run(3, '天气', '', 2)
db.prepare('INSERT INTO kw VALUES (?,?,?,?)').run(4, '出门', '', 2)
db.prepare('INSERT INTO kw_link VALUES (?,?,?,?)').run('sum1', 1, 1, 3)
db.prepare('INSERT INTO kw_link VALUES (?,?,?,?)').run('sum1', 2, 1, 3)

db.prepare('INSERT INTO frag VALUES (?,?,?,?,?,?,?,?)').run('f2', 's2', 1, 0, 'user', 0, 12, '天气不错适合出门。')
db.prepare('INSERT INTO sent VALUES (?,?,?,?)').run('sent2', 'f2', 0, 8)
db.prepare('INSERT INTO summary VALUES (?,?,?,?,?,?,?,?)').run('sum2', 's2', 1, 'misc', 'search', '天气不错适合出门', 0, 'f2')
db.prepare('INSERT INTO frag_summary VALUES (?,?)').run('f2', 'sum2')
db.prepare('INSERT INTO kw_link VALUES (?,?,?,?)').run('sum2', 3, 1, 2)
db.prepare('INSERT INTO kw_link VALUES (?,?,?,?)').run('sum2', 4, 1, 2)

db.prepare('INSERT INTO frag VALUES (?,?,?,?,?,?,?,?)').run('f3', 's3', 1, 0, 'user', 0, 30, 'soulweave 里先看日志再改代码，再提交。')
db.prepare('INSERT INTO sent VALUES (?,?,?,?)').run('sent3', 'f3', 0, 12)
db.prepare('INSERT INTO summary VALUES (?,?,?,?,?,?,?,?)').run('sum3', 's3', 1, 'work', 'search', 'soulweave 里先看日志再改代码', 0, 'f3')
db.prepare('INSERT INTO frag_summary VALUES (?,?)').run('f3', 'sum3')
db.prepare('INSERT INTO kw_link VALUES (?,?,?,?)').run('sum3', 1, 1, 3)
db.prepare('INSERT INTO kw_link VALUES (?,?,?,?)').run('sum3', 2, 1, 3)

// 没有任何命题记录的一条摘要：以前会被三态门排后，现在应和别的候选同权。
db.prepare('INSERT INTO frag VALUES (?,?,?,?,?,?,?,?)').run('f4', 's4', 1, 0, 'user', 0, 22, '先看日志再改代码，别猜。')
db.prepare('INSERT INTO summary VALUES (?,?,?,?,?,?,?,?)').run('sum4', 's4', 1, 'work', 'search', '先看日志再改代码，别猜', 0, 'f4')
db.prepare('INSERT INTO frag_summary VALUES (?,?)').run('f4', 'sum4')
db.prepare('INSERT INTO kw_link VALUES (?,?,?,?)').run('sum4', 1, 1, 3)
db.prepare('INSERT INTO kw_link VALUES (?,?,?,?)').run('sum4', 2, 1, 3)
db.close()

let failed = 0
function expect(name, cond, extra = '') {
  if (cond) console.log(`PASS ${name}`)
  else {
    failed += 1
    console.log(`FAIL ${name} ${extra}`)
  }
}

const hit = searchMatrixRecall(dbPath, '日志 代码', 3)
expect('没有 prop_claim 表也能召回', hit.entries.length === 3, JSON.stringify(hit))
expect('落到摘要而不是散句', hit.entries[0]?.id === 'sum1', JSON.stringify(hit.entries[0]))
expect('不再输出 room / verified 字段', hit.entries.every((e) => !('room' in e) && !('verified' in e)), JSON.stringify(hit.entries[0]))

// 在场项目加权：命中当前 workspace 名的摘要排前面。
const baseOrder = searchMatrixRecall(dbPath, '日志 代码', 3)
const projectOrder = searchMatrixRecall(dbPath, '日志 代码', 3, { project: 'soulweave' })
expect(
  '当前项目摘要被抬到前面',
  baseOrder.entries[0]?.id === 'sum1' && projectOrder.entries[0]?.id === 'sum3',
  JSON.stringify({ base: baseOrder.entries.map((e) => e.id), project: projectOrder.entries.map((e) => e.id) }),
)

const low = searchMatrixRecall(dbPath, '天气 心情', 3)
expect('低覆盖不注入', low.entries.length === 0 && low.suppressFallback === true, JSON.stringify(low))

// 长句兜底（2026-12-06）：整句种子多，coverage 必然过不了闸；切句后单句与正文
// 连续重合 >=6 字才注入。全程只数证据，不用相似度分数。
const longHit = searchMatrixRecall(dbPath, '嗯呐。先看日志再改代码。明天还要早起上班。晚上别熬夜。中午吃什么好呢。', 3)
expect('长句走切句兜底', longHit.entries.length > 0 && longHit.note.includes('切句兜底'), JSON.stringify(longHit))
expect(
  '切句兜底只收连续重合的证据',
  longHit.entries.every((e) => ['sum1', 'sum3', 'sum4'].includes(e.id)),
  JSON.stringify(longHit.entries.map((e) => e.id)),
)

// 分句各自撞一条摘要、但没有一条被两个分句同时命中，也不拼成一条。
const crossMiss = searchMatrixRecall(dbPath, '日志和代码后天再说。天气适合出门。今天早点睡。明天还要早起上班。晚上别熬夜。', 3)
expect('分句撞不同摘要不拼成一条', crossMiss.entries.length === 0, JSON.stringify(crossMiss))

// same_fact 边存在时合并重复摘要；老库没有 fact_edge 表时原样工作。
const db2 = new DatabaseSync(dbPath)
db2.exec("CREATE TABLE fact_edge (a TEXT, b TEXT, kind TEXT, why TEXT, created_at INTEGER)")
db2.prepare('INSERT INTO fact_edge VALUES (?,?,?,?,?)').run('sum1', 'sum4', 'same_fact', '同一句', 0)
db2.close()
const merged = searchMatrixRecall(dbPath, '日志 代码', 3)
expect(
  'same_fact 合并同事实摘要',
  merged.entries.some((e) => e.mergedSameFact === true) && merged.entries.filter((e) => e.id === 'sum1' || e.id === 'sum4').length === 1,
  JSON.stringify(merged.entries.map((e) => ({ id: e.id, merged: e.mergedSameFact }))),
)

rmSync(dir, { recursive: true, force: true })
if (failed) process.exit(1)
console.log('\n召回桥 9/9 通过')
