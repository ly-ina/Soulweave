#!/usr/bin/env node
/** 临时验收：在线 ingestTurn 是否自动补「原文有、摘要没有」的差额关键词。 */
import '../io-node.mjs'
import { DatabaseSync } from 'node:sqlite'
import { unlinkSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { ensureTreeSchema } from '../core/tree/schema.mjs'
import { buildTurnRecord, ingestTurn } from '../core/tree/ingest.mjs'
import { createTokenizer } from '../core/tree/terms.mjs'

const file = join(tmpdir(), `soulweave-fragkw-${process.pid}.db`)
if (existsSync(file)) unlinkSync(file)
const db = new DatabaseSync(file)
ensureTreeSchema(db)
const tokenizer = createTokenizer()
const msgs = [
  { role: 'user', text: '我们下周要搬家，搬家公司报价差很多，托运也要提前约。', seq: 1, t: 1 },
  { role: 'assistant', text: '好，我记下了。', seq: 2, t: 2 },
]
const rec = buildTurnRecord({ sid: 's-fragkw', turn: 1, msgs, tokenizer, topk: 2 })
if (!(rec.fragTf instanceof Map) || rec.fragTf.size === 0) throw new Error('buildTurnRecord 没产出 fragTf')
// 模拟摘要只覆盖了很小一块：摘要词频只留两个泛词，原文词频保留搬家/托运。
rec.tf = new Map([['我们', 1], ['下周', 1]])
rec.fragTf = tokenizer.count('我们下周要搬家，搬家公司报价差很多，托运也要提前约。')
ingestTurn(db, rec, { now: 1 })
const terms = db.prepare('SELECT k.term, l.tf, l.weight FROM kw_link l JOIN kw k ON k.id=l.kw_id WHERE l.summary_id=? ORDER BY k.term').all(rec.id)
const names = terms.map((r) => r.term)
if (!names.includes('搬家')) throw new Error(`差额词没补进来：${names.join(',')}`)
if (!terms.every((r) => r.weight > 0)) throw new Error('存在非正权重')
if (new Set(names).size !== names.length) throw new Error('kw_link 重复')

// 关闭开关时不应补
const msgs2 = msgs.map((m) => ({ ...m, seq: m.seq + 10 }))
const rec2 = buildTurnRecord({ sid: 's-fragkw', turn: 2, msgs: msgs2, tokenizer, topk: 2 })
rec2.tf = new Map([['我们', 1]])
rec2.fragTf = tokenizer.count('我们下周要搬家，托运也要提前约。')
ingestTurn(db, rec2, { now: 2, fragKeywordTopk: 0 })
const names2 = db.prepare('SELECT k.term FROM kw_link l JOIN kw k ON k.id=l.kw_id WHERE l.summary_id=?').all(rec2.id).map((r) => r.term)
if (names2.includes('搬家')) throw new Error('fragKeywordTopk=0 仍补了词')

db.close()
unlinkSync(file)
console.log(`ok fragkw=${names.filter((n) => ['搬家', '托运'].includes(n)).join('+')} links=${names.length}`)
