// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * core/tree/ingest.mjs —— 单轮增量写树（frag / summary / kw / kw_link）。
 *
 * 和 tools/build-tree.mjs 的分工：
 *   - build-tree 是离线全量回填，批量算 df、统一权重；
 *   - 这里是**在线单轮写入**，turn/end 时立刻落库，下一句就能检索到。
 * 两边共用 summary/terms 的同一套抽取逻辑，ID 口径也一致（`sid:t<turn>`），
 * 所以先在线写、以后全量重建不会打架（同 ID 覆盖）。
 *
 * 只写这四张表；原文全文仍在会话/`soul.db`，frag 只存切块后的短文本。
 * 零依赖：只认 node:sqlite 的 DatabaseSync 接口（prepare/exec）。
 */
import { splitFragments, extractiveSummary, classifyZone, stripNoise } from './summary.mjs'
import { kwWeight } from './weights.mjs'
import { pickFragKeywords } from './frag-kw.mjs'

export const INGEST_MODEL = 'extractive-v3'

/**
 * 自指块标记：助手在讨论「命题判据 / 房间投影 / 过审结果」的段落，
 * 不是记忆本身。落 frag 时打 `assistant_meta`，投影时整块跳过。
 * 只认判定词，不认普通的技术结论——架构结论仍然要进记忆。
 */
const SELF_META_RE =
  /(gate[-_ ]?v?\d|\bgate\b|gate_status|gate_rule|shape_missing|G2:[a-z]|PROC_[A-Z]|actionSpan|criterion\?|false positive|\bapproved\b|\brejected\b|room_projection|prop_claim|prop-v3|\bprocedural\b|\bexecutive\b|\bsalient\b|\bspatial\b|\bprojection\b|\btrigger\b|※校|判据|脚手架|过审|误判|误报|漏报|抽样|回归测试|test-claims|meta\/critique)/i

export function sourceKindOf(role, text) {
  if (String(role || '') !== 'assistant') return null
  return SELF_META_RE.test(String(text || '')) ? 'assistant_meta' : null
}

/** 投影侧统一口径：列里有标记就用列，旧数据现算。 */
export function sourceKindOfFrag(row) {
  if (!row) return null
  return row.source_kind || sourceKindOf(row.role, row.text)
}

export function isSelfMetaFrag(row) {
  return sourceKindOfFrag(row) === 'assistant_meta'
}

const norm = (s) =>
  String(s || '')
    .replace(/\s+/g, ' ')
    .trim()

function commonPrefixLen(a, b) {
  const n = Math.min(a.length, b.length)
  let i = 0
  while (i < n && a[i] === b[i]) i++
  return i
}

/**
 * 从本轮 frag 里挑出摘要的主来源。只认原文前缀/完全相等，不做语义猜测。
 * 返回 null 表示无法确定——宁可空着，也不硬指一个 id。
 */
export function pickPrimaryFrag(summaryText, frags) {
  const text = norm(summaryText)
  const list = (frags || []).filter((f) => f && f.id && norm(f.text))
  if (!text || !list.length) return null

  const exact = list.filter((f) => norm(f.text) === text)
  if (exact.length) {
    exact.sort((a, b) => (a.seq - b.seq) || (a.idx - b.idx))
    return { fragId: exact[0].id, method: exact.length === 1 ? 'exact' : 'exact_multi', confidence: exact.length === 1 ? 1 : 0.8 }
  }

  // 长轮次摘要是「用户首句 → 回应首句」，用户那半句是主来源。
  const head = text.includes(' → ') ? norm(text.split(' → ', 1)[0]) : text
  let best = null
  for (const f of list) {
    const t = norm(f.text)
    const c = commonPrefixLen(head, t)
    if (c < Math.min(8, head.length)) continue
    const score = c / head.length
    if (!best || score > best.confidence) best = { fragId: f.id, method: 'prefix', confidence: +score.toFixed(3) }
  }
  if (best) return best

  // 摘要可能比 frag 还短，或 frag 是摘要的前缀（很少见）。
  for (const f of list) {
    const t = norm(f.text)
    const c = commonPrefixLen(text, t)
    if (c >= Math.min(8, t.length)) {
      return { fragId: f.id, method: 'prefix_reverse', confidence: +(c / Math.max(text.length, t.length)).toFixed(3) }
    }
  }
  return null
}

/** 一轮消息 → 可落库的 frag + summary（纯函数，不碰库；给测试直接调）。 */
export function buildTurnRecord({ sid, turn, msgs, tokenizer, maxMsg = 8000, topk = 8 }) {
  const list = (msgs || [])
    .filter((m) => m && typeof m.text === 'string' && m.text.trim() !== '')
    .map((m) => ({ ...m, text: String(m.text) }))
  if (!list.length) return null

  const allText = list.map((m) => m.text).join('\n')
  const summaryText = extractiveSummary(list.map((m) => ({ role: m.role, text: m.text.slice(0, maxMsg) })))
  if (!summaryText) return null

  const zone = classifyZone(stripNoise(allText.slice(0, 4000))).zone
  const id = `${sid}:t${turn}`
  const frags = []
  for (const m of list) {
    splitFragments(m.text, { max: 500, overlap: 80 }).forEach((p, idx) => {
      frags.push({
        id: `${sid}:${m.seq}:${idx}`, sid, seq: Number(m.seq) || 0, idx,
        role: m.role || '', t: Number(m.t) || 0, len: p.text.length, text: p.text,
        source_kind: sourceKindOf(m.role, p.text),
      })
    })
  }
  const tf = tokenizer ? tokenizer.count(summaryText) : new Map()
  // 原文 frag 的独立词频：摘要没覆盖到的源词，靠它在落库时补差额。
  const fragTf = tokenizer ? tokenizer.count(frags.map((f) => f.text).join('\n')) : new Map()
  const primary = pickPrimaryFrag(summaryText, frags)
  // ※记/※办/※结 是落点型摘要：不要求指回某条原文，知道落到哪就够了。
  const landingOnly = !primary && /^\s*※/.test(summaryText)
  return {
    id, sid, turn, zone, layer: 'search', text: summaryText, model: INGEST_MODEL,
    srcLen: allText.length, t: Number(list[0].t) || 0,
    userSeq: Number(list[0].seq) || 0, frags, tf, fragTf, topk,
    primaryFragId: primary?.fragId || null,
    primaryMethod: primary?.method || (landingOnly ? 'landing_only' : null),
    primaryConfidence: primary?.confidence ?? (landingOnly ? 1 : null),
  }
}

/**
 * 一条「已落库条目」（记忆 / 待办）→ 词网 summary 记录。
 *
 * 和 buildTurnRecord 的区别：没有对话轮，frag 就是条目本身；关键词是用户显式写的，
 * 直接抬 tf 进图，保证它一定长成 kw 节点（正文抽词可能切不出来）。
 * id 由调用方给（用记忆/待办的主键），重复消费同一事件只会覆盖同一行。
 */
export function buildEntryRecord({ id, text, keywords = [], tokenizer, zone, t = Date.now(), keywordBoost = 6 }) {
  const body = String(text ?? '').trim()
  const key = String(id ?? '').trim()
  if (body === '' || key === '') return null
  const stamp = Number(t) || Date.now()
  const tf = tokenizer ? tokenizer.count(body) : new Map()
  const fragTf = tokenizer ? tokenizer.count(body) : new Map()
  for (const raw of Array.isArray(keywords) ? keywords : []) {
    const term = String(raw ?? '').trim()
    if (term === '') continue
    tf.set(term, Math.max(Number(tf.get(term)) || 0, keywordBoost))
  }
  return {
    id: `memprobe:${key}`, sid: 'memprobe', turn: 0,
    zone: zone || classifyZone(stripNoise(body.slice(0, 2000))).zone,
    layer: 'search', text: body, model: 'entry-v1',
    srcLen: body.length, t: stamp,
    frags: [{ id: `memprobe:${key}:f0`, sid: 'memprobe', seq: 0, idx: 0, role: 'entry', t: stamp, len: body.length, text: body, source_kind: 'entry' }],
    tf, fragTf, topk: Math.max(16, (Array.isArray(keywords) ? keywords.length : 0) + 10),
    primaryFragId: `memprobe:${key}:f0`, primaryMethod: 'entry', primaryConfidence: 1,
  }
}

/** 这个会话下一个该用的 turn 号（在线写与 build-tree 的切轮口径一致）。 */
export function nextTurn(db, sid) {
  const row = db.prepare('SELECT COALESCE(MAX(turn), 0) AS n FROM summary WHERE sid = ?').get(String(sid))
  return Number(row?.n) || 0
}

/**
 * 写一轮。同一个 `sid:t<turn>` 重跑会先清掉旧 summary/frag_link 再覆盖，不会重复累加 df。
 * @returns {{summaryId:string, frags:number, links:number}}
 */
export function ingestTurn(db, rec, { now = Date.now(), fragKeywordTopk = 3, fragKeywordMaxTf = 2 } = {}) {
  if (!rec || !rec.id) return { summaryId: '', frags: 0, links: 0 }
  const touched = []
  db.exec('BEGIN IMMEDIATE')
  try {
    const oldFrags = db.prepare('SELECT frag_id FROM frag_summary WHERE summary_id = ?').all(rec.id)
    db.prepare('DELETE FROM kw_link WHERE summary_id = ?').run(rec.id)
    db.prepare('DELETE FROM frag_summary WHERE summary_id = ?').run(rec.id)
    const delFrag = db.prepare('DELETE FROM frag WHERE id = ?')
    for (const row of oldFrags) delFrag.run(row.frag_id)
    db.prepare('DELETE FROM summary WHERE id = ?').run(rec.id)

    const insFrag = db.prepare(
      'INSERT INTO frag(id,sid,seq,idx,role,t,len,text,source_kind) VALUES (?,?,?,?,?,?,?,?,?)',
    )
    const linkFrag = db.prepare('INSERT OR REPLACE INTO frag_summary(frag_id,summary_id) VALUES (?,?)')
    for (const f of rec.frags || []) {
      insFrag.run(f.id, f.sid, f.seq, f.idx, f.role, f.t, f.len, f.text, f.source_kind || null)
      linkFrag.run(f.id, rec.id)
    }

    // SPEC-V2 §1：summary 绑到「这一轮之前最近的一次工具调用」的 scene 上。
    let sceneId = rec.sceneId || null
    if (!sceneId) {
      try {
        sceneId = db.prepare('SELECT id FROM scene WHERE sid = ? ORDER BY seq DESC, t DESC LIMIT 1')
          .get(rec.sid)?.id || null
      } catch { sceneId = null }
    }
    db.prepare(`INSERT INTO summary(id,sid,turn,zone,layer,text,model,src_len,t,created_at,scene_id,primary_frag_id,primary_method,primary_confidence)
                VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      rec.id, rec.sid, rec.turn, rec.zone || 'misc', rec.layer || 'search',
      rec.text, rec.model || INGEST_MODEL, rec.srcLen || 0, rec.t || 0, now, sceneId,
      rec.primaryFragId || null, rec.primaryMethod || null, rec.primaryConfidence ?? null,
    )

    // 词先全部挂上（weight 先占位），再按库里现算的 df 算权重、砍到 topk。
    // df 必须包含本轮，所以顺序是「插 link → 重算 df → 算权重」。
    const N = Number(db.prepare('SELECT COUNT(*) AS n FROM summary').get()?.n) || 1
    const upsertKw = db.prepare('INSERT INTO kw(term,scene,df) VALUES (?,?,0) ON CONFLICT(term,scene) DO NOTHING')
    const findKw = db.prepare('SELECT id FROM kw WHERE term = ? AND scene = ?')
    const insLink = db.prepare('INSERT OR REPLACE INTO kw_link(summary_id,kw_id,tf,weight) VALUES (?,?,?,1)')
    const tfOf = new Map()
    for (const [term, f] of rec.tf || new Map()) {
      upsertKw.run(term, '')
      const kid = findKw.get(term, '')?.id
      if (!kid) continue
      insLink.run(rec.id, kid, f)
      tfOf.set(kid, f)
      touched.push(kid)
    }

    const updDf = db.prepare('UPDATE kw SET df=(SELECT COUNT(*) FROM kw_link WHERE kw_id=kw.id) WHERE id=?')
    const readDf = db.prepare('SELECT df FROM kw WHERE id=?')
    const updW = db.prepare('UPDATE kw_link SET weight=? WHERE summary_id=? AND kw_id=?')
    const delLink = db.prepare('DELETE FROM kw_link WHERE summary_id=? AND kw_id=?')
    const scored = []
    for (const kid of new Set(touched)) {
      updDf.run(kid)
      const df = Math.max(1, Number(readDf.get(kid)?.df) || 1)
      // +1 平滑：库里只有这一条时 df=N=1，log(N/df)=0 会把词全删光。
      const w = kwWeight(tfOf.get(kid) || 1, df, N)
      if (w > 0) { updW.run(Number(w.toFixed(4)), rec.id, kid); scored.push([kid, w]) }
      else delLink.run(rec.id, kid)
    }
    scored.sort((a, b) => b[1] - a[1])
    for (const [kid] of scored.slice(rec.topk || 8)) delLink.run(rec.id, kid)

    // 砍完 topk 后 df 会变，再统一重算一次并清掉空词
    const delKw = db.prepare('DELETE FROM kw WHERE id=? AND df=0')
    for (const kid of new Set(touched)) { updDf.run(kid); delKw.run(kid) }

    // 修剪后 df 才定稿。保留下来的边要按最终 df 重算一次，
    // 否则它们会带着「修剪前」的旧刻度留在库里（刻度随时间漂移的根因之一）。
    const readKept = db.prepare(
      'SELECT l.kw_id, l.tf, k.df FROM kw_link l JOIN kw k ON k.id = l.kw_id WHERE l.summary_id = ?',
    )
    for (const row of readKept.all(rec.id)) {
      updW.run(kwWeight(row.tf, row.df, N), rec.id, row.kw_id)
    }

    // 原文 frag 差额补词：摘要里没出现的源词（如「搬家」/「托运」）也要进词图。
    // 选取规则和 scripts/dream-frag-kw.mjs 一致；在线增量用现有 kw.df 估 df，
    // 未知词按 1 计。只补 topk，不动已有词，权重随后统一按 kw.df 定稿。
    if (fragKeywordTopk > 0 && rec.fragTf instanceof Map && rec.fragTf.size) {
      const have = new Set(
        db.prepare('SELECT k.term FROM kw_link l JOIN kw k ON k.id=l.kw_id WHERE l.summary_id=?')
          .all(rec.id).map((r) => r.term),
      )
      const readDfOnly = db.prepare("SELECT df FROM kw WHERE term=? AND scene=''")
      const picked = pickFragKeywords(rec.fragTf, have, (term, tf) => {
        const df = Number(readDfOnly.get(term)?.df) || 1
        return kwWeight(tf, df, N)
      }, { topk: fragKeywordTopk, maxTf: fragKeywordMaxTf })

      const fragTouched = []
      const insFragLink = db.prepare('INSERT OR IGNORE INTO kw_link(summary_id,kw_id,tf,weight) VALUES (?,?,?,0)')
      for (const p of picked) {
        upsertKw.run(p.term, '')
        const kid = findKw.get(p.term, '')?.id
        if (!kid) continue
        insFragLink.run(rec.id, kid, p.tf)
        fragTouched.push(kid)
      }
      const readFragTf = db.prepare('SELECT tf FROM kw_link WHERE summary_id=? AND kw_id=?')
      for (const kid of fragTouched) {
        updDf.run(kid)
        const df = Math.max(1, Number(readDf.get(kid)?.df) || 1)
        const tf = Number(readFragTf.get(rec.id, kid)?.tf) || 1
        const w = kwWeight(tf, df, N)
        if (w > 0) updW.run(Number(w.toFixed(4)), rec.id, kid)
        else delLink.run(rec.id, kid)
      }
      for (const kid of fragTouched) { updDf.run(kid); delKw.run(kid) }
    }

    db.exec('COMMIT')
  } catch (e) {
    try { db.exec('ROLLBACK') } catch {}
    throw e
  }
  return { summaryId: rec.id, frags: (rec.frags || []).length, links: touched.length }
}

