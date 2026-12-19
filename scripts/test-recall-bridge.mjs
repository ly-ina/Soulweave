// 回归：运行时召回桥现在只由词图 + 摘要正文覆盖决定；没有任何命题/房间依赖。
// 2026-12-03：命题门从运行时移除（A/B 无收益），这个测试故意**不建** prop_claim 表。
import './../io-node.mjs'
import './../storage/node-sqlite.mjs'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { recentCharRecall, searchMatrixRecall } from './../core/tree/recall-bridge.mjs'
import { createTokenizer } from '../core/tree/terms.mjs'
import { normalizeConfig } from '../core/config.mjs'
import { createTools } from '../adapters/dsh/apply.mjs'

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
let total = 0
function expect(name, cond, extra = '') {
  total += 1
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

// 24h 单字兜底（2026-12-19）：整词索引把「等级/降级/级别」隔开，最近一天按内容单字补召回。
const NOW = Math.floor(Date.now() / 1000) * 1000
const db3 = new DatabaseSync(dbPath)
const addSummary = db3.prepare('INSERT INTO summary (id,sid,turn,zone,layer,text,t,primary_frag_id) VALUES (?,?,?,?,?,?,?,?)')
addSummary.run('sum-old-rank', 's9', 1, 'work', 'search', '小汐的推理等级还没升上去', NOW - 10 * 86400000, null)
addSummary.run('sum-recent-demote', 's9', 2, 'work', 'search', '小汐在纳心里降级了', NOW - 3600000, null)
addSummary.run('sum-recent-other', 's9', 3, 'work', 'search', '小汐今天很开心', NOW - 7200000, null)
db3.prepare('INSERT INTO kw VALUES (?,?,?,?)').run(5, '等级', '', 2)
db3.prepare('INSERT INTO kw_link VALUES (?,?,?,?)').run('sum-old-rank', 5, 1, 3)
db3.close()
let splits = 0
const tokenizer = { ...createTokenizer(), contentChars: () => { splits++; return ['等', '级'] } }
const passive = searchMatrixRecall(dbPath, '等级', 5, { now: NOW, project: 'soulweave', tokenizer })
expect('被动入口不拆字、不补查', splits === 0 && passive.entries.length === 1 && passive.entries[0].id === 'sum-old-rank' && !passive.entries[0].charRecent)
const recentHit = searchMatrixRecall(dbPath, '等级', 5, { now: NOW, recentChars: true })
const recentIds = recentHit.entries.map((e) => e.id)
expect('24h 单字兜底把降级捞回来', recentIds.includes('sum-recent-demote'), JSON.stringify(recentIds))
expect(
  '降级排在旧的整词等级命中前',
  recentIds.indexOf('sum-recent-demote') >= 0 && recentIds.indexOf('sum-recent-demote') < recentIds.indexOf('sum-old-rank'),
  JSON.stringify(recentHit.entries.map((e) => ({ id: e.id, score: e.score, hits: e.charHits }))),
)
const expiredHit = searchMatrixRecall(dbPath, '等级', 5, { now: NOW + 2 * 86400000, recentChars: true })
expect('24h 外不再单字兜底', !expiredHit.entries.some((e) => e.id === 'sum-recent-demote'), JSON.stringify(expiredHit.entries.map((e) => e.id)))

const tool = createTools(normalizeConfig({ memoryDbPath: dbPath, stateDir: dir, memoryBackend: 'none', notesDir: dir, logPath: join(dir, 'test.log') })).find(t => t.name === 'soul_recall')
expect('工具显式布尔开关', tool.parameters.properties.recentChars?.type === 'boolean')
const manual = await tool.execute({ query: '等级', recentChars: true, limit: 1 })
expect('手动工具只取一条，标出命中字', manual.ok && manual.sources.memory === 1 && manual.text.includes('sum-recent-demote') && manual.text.includes('命中字：级') && !manual.text.includes('sum-old-rank'))
const single = await tool.execute({ query: '级', recentChars: true })
expect('手动直接搜单字也能命中', single.ok && single.text.includes('sum-recent-demote'))
const plain = await tool.execute({ query: '等级' })
expect('补查不会影响下一次普通查询', plain.ok && plain.text.includes('sum-old-rank') && !plain.text.includes('sum-recent-demote'))
expect('手动模式不绕过分区', !(await tool.execute({ query: '等级', recentChars: true, zone: 'work' })).ok)
const edge = new DatabaseSync(dbPath)
const add = edge.prepare('INSERT INTO summary (id,text,t) VALUES (?,?,?)')
for (const [id,t] of [['old-ms',NOW-86400001],['left-s',NOW/1000-86400],['right-ms',NOW],['future-s',NOW/1000+1]]) add.run(id,'降级',t)
add.run('common','等待小狗',NOW)
const boundary = recentCharRecall(edge, '等级', { now: NOW, windowMs: 2 * 86400000 })
expect('秒毫秒闭区间，不能扩大到 48h', boundary.map(e=>e.id).join(',') === 'right-ms,sum-recent-demote,left-s')
expect('常见字单独命中不收', ['等','小'].every(q => recentCharRecall(edge, q, {now: NOW}).length === 0))
edge.close()

rmSync(dir, { recursive: true, force: true })
if (failed) process.exit(1)
console.log(`\n召回桥 ${total}/${total} 通过`)
