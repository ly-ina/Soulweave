// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * adapters/dsh/net-bridge.mjs —— 触发词写入的条目 → 词网（summary / kw / kw_link）。
 *
 * 为什么在 adapters：memory 层不许 import core（分层硬规矩），
 * 而抽词与建图在 core/tree。这里只做装配：memory 落库成功后，把「真的写进去了」
 * 的条目补一条 summary，让关键词长成 kw 节点，检索能按词图找到它。
 *
 * 幂等：summary id 用 `memprobe:<记忆/待办 id>`，同一事件重复消费只会覆盖同一行，
 * 不会在词网里长出第二份。
 *
 * 失败一律吞掉：词网只是检索增强，写不进去不能反过来打断记录本身。
 */
import { buildEntryRecord, ingestTurn } from '../../core/tree/ingest.mjs'
import { ensureTreeSchema } from '../../core/tree/schema.mjs'
import { createTokenizer } from '../../core/tree/terms.mjs'
import { closeQuietly, openDatabase } from '../../storage/index.mjs'

let tokenizer = null
function getTokenizer() {
  if (!tokenizer) tokenizer = createTokenizer()
  return tokenizer
}

/**
 * @param {string} dbPath 词网所在的库（运行时就是 memoryDbPath）
 * @param {Array<{id:string,text:string,keywords?:string[],t?:number}>} entries
 * @returns {{written:number, failed:number, skipped:number}}
 */
export function bridgeEntries(dbPath, entries, { now = Date.now() } = {}) {
  const list = (Array.isArray(entries) ? entries : []).filter(
    (e) => e && String(e.id ?? '').trim() !== '' && String(e.text ?? '').trim() !== '',
  )
  if (list.length === 0) return { written: 0, failed: 0, skipped: 0 }
  if (String(dbPath ?? '').trim() === '') return { written: 0, failed: 0, skipped: list.length }

  const db = openDatabase(dbPath)
  if (!db) return { written: 0, failed: 0, skipped: list.length }

  let written = 0
  let failed = 0
  try {
    ensureTreeSchema(db)
    const tok = getTokenizer()
    for (const entry of list) {
      try {
        const rec = buildEntryRecord({
          id: entry.id,
          text: entry.text,
          keywords: entry.keywords,
          tokenizer: tok,
          t: entry.t ?? now,
        })
        if (!rec) {
          failed += 1
          continue
        }
        ingestTurn(db, rec, { now })
        written += 1
      } catch {
        failed += 1
      }
    }
  } finally {
    closeQuietly(db)
  }
  return { written, failed, skipped: 0 }
}
