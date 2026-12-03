#!/usr/bin/env node
// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * scripts/test-source-kind.mjs —— 写入侧自指标记回归。
 *
 * 盯三件事：
 *   1. 助手讨论「判据/投影/过审」的段落被标成 assistant_meta；
 *   2. 普通技术结论、用户消息不会被误标；
 *   3. 老库 frag 没有 source_kind 时，ensureTreeSchema 能补列，
 *      ingestTurn 能原样写进去。
 *
 * 跑法：node scripts/test-source-kind.mjs
 */
import '../io-node.mjs'
import '../storage/node-sqlite.mjs'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { ensureTreeSchema } from '../core/tree/schema.mjs'
import { ingestTurn, sourceKindOf, sourceKindOfFrag, isSelfMetaFrag } from '../core/tree/ingest.mjs'

let failed = 0
function expect(name, cond, extra = '') {
  if (cond) console.log(`PASS ${name}`)
  else {
    failed += 1
    console.log(`FAIL ${name} ${extra}`)
  }
}

// ---- 1. 判定口径 ----
expect('标：G2:shape_missing 抽样', sourceKindOf('assistant', 'G2:shape_missing 抽样 40 条，判据太窄') === 'assistant_meta')
expect('标：actionSpan 分析', sourceKindOf('assistant', 'actionSpan 是「动作，不是纯点坐标」') === 'assistant_meta')
expect('标：过审讨论', sourceKindOf('assistant', '这条应该 approved 还是 rejected？') === 'assistant_meta')
expect('不标：普通技术结论', sourceKindOf('assistant', '结论：先备份再删，路径在 E:\\Bak') === null)
expect('不标：用户消息', sourceKindOf('user', 'G2:shape_missing 是什么？') === null)
expect('不标：空', sourceKindOf('', '') === null)
expect('旧行现算', sourceKindOfFrag({ role: 'assistant', text: '房间投影判据要改' }) === 'assistant_meta')
expect('旧行普通', isSelfMetaFrag({ role: 'assistant', text: '今天把插件装好了' }) === false)

// ---- 2. 老库补列 ----
const dir = mkdtempSync(join(tmpdir(), 'soul-src-'))
const dbPath = join(dir, 'memory.db')
const db = new DatabaseSync(dbPath)
db.exec(`CREATE TABLE frag (id TEXT PRIMARY KEY, sid TEXT NOT NULL, seq INTEGER NOT NULL,
  idx INTEGER NOT NULL, role TEXT, t INTEGER, len INTEGER NOT NULL DEFAULT 0, text TEXT NOT NULL);`)
ensureTreeSchema(db)
const cols = db.prepare('PRAGMA table_info(frag)').all().map((c) => c.name)
expect('迁移：老 frag 补 source_kind', cols.includes('source_kind'), JSON.stringify(cols))

// ---- 3. ingestTurn 写标记 ----
const metaText = 'G2:shape_missing 抽样：投影说属于此房，但脚手架没识别出判据'
const rec = {
  id: 's:t1', sid: 's', turn: 1, zone: 'work', layer: 'search', text: '先看日志', srcLen: 20,
  t: 0, topk: 8, tf: new Map(),
  frags: [
    {
      id: 's:1:0', sid: 's', seq: 1, idx: 0, role: 'assistant', t: 0, len: metaText.length,
      text: metaText, source_kind: sourceKindOf('assistant', metaText),
    },
    {
      id: 's:1:1', sid: 's', seq: 1, idx: 1, role: 'user', t: 0, len: 6, text: '看日志',
      source_kind: sourceKindOf('user', '看日志'),
    },
  ],
}
ingestTurn(db, rec)
const rows = db.prepare('SELECT id, source_kind FROM frag ORDER BY id').all()
expect('写入：assistant_meta 落库', rows[0]?.source_kind === 'assistant_meta', JSON.stringify(rows))
expect('写入：用户行不标', rows[1]?.source_kind === null, JSON.stringify(rows))

db.close()
rmSync(dir, { recursive: true, force: true })
console.log(`\ntest-source-kind: ${failed === 0 ? 'ALL PASS' : `${failed} failed`}`)
process.exit(failed === 0 ? 0 : 1)
