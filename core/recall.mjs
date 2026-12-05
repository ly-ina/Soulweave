// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * recall —— 三源检索、原文库/规则/笔记搜索、persist（零宿主依赖）。
 */

import {
  envAll,
  existsSync,
  join,
  pathToFileURL,
  platform,
  readFileSync,
  readdirSync,
  relative,
  requireResolve,
  resolve,
  sep,
  spawnProcess,
  statSync,
  writeFileSync,
} from '../io.mjs'
import * as builtinMemory from '../memory/builtin.mjs'
import { searchSoulIndex } from './soul-index.mjs'
import { PLUGIN_DIR, asText, asInt, clip, estimateTokens, dsHome } from './text.mjs'
import { RECALL_MAX_CHARS } from './constants.mjs'
import { inWindow, parseTimeWindow } from './time-window.mjs'
import { createMemoryBackend, hitAll, snippetAround, wordsOf, searchMemoryMeow, scoreOf } from './search.mjs'
import { createHybridSearch } from './hybrid.mjs'
import { searchMatrixRecall } from './tree/recall-bridge.mjs'
import { searchSentences } from './tree/retrieve.mjs'
import { openReadonly, closeQuietly } from '../storage/index.mjs'
import { ZONE_IDS, ZONES, scanZones, searchZones } from './zones.mjs'
import { normalizeConfig } from './config.mjs'

function packageRequireBases() {
  const bases = [join(PLUGIN_DIR, 'package.json')]
  try {
    for (const item of readdirSync(join(dsHome(), 'profiles'), { withFileTypes: true })) {
      if (item.isDirectory()) bases.push(join(dsHome(), 'profiles', item.name, 'package.json'))
    }
  } catch {
    /* 没有 profiles 目录就只用插件自己 */
  }
  return bases
}

export async function resolveSealedModule(options = {}) {
  const spec = asText(options.sealedModule)
  if (!spec) return { module: null, via: 'none', error: '未配置 sealedSegmentsModule' }
  if (/[\\/]/.test(spec) || /\.m?js$/i.test(spec)) {
    const absolute = resolve(PLUGIN_DIR, spec)
    try {
      return { module: await import(pathToFileURL(absolute).href), via: 'path' }
    } catch (error) {
      return { module: null, via: 'path', error: String(error?.message ?? error) }
    }
  }
  try {
    return { module: await import(spec), via: 'import' }
  } catch {
    /* 插件目录解析不到包名，继续用 profile 的 node_modules 试 */
  }
  for (const base of packageRequireBases()) {
    try {
      const file = requireResolve(base, spec)
      return { module: await import(pathToFileURL(file).href), via: 'require' }
    } catch {
      /* 下一个候选 */
    }
  }
  return { module: null, via: 'none', error: `找不到模块 ${spec}` }
}

/** 封存源复用 `dsh-sealed-segments` 的导出函数（§13.4），失败则明确报告而不是静默空结果。 */
export function createArchiveSearch(options) {
  let cached = null
  let reader = null
  return async function searchArchiveSource(words, limit) {
    cached ??= resolveSealedModule(options)
    const resolved = await cached
    if (!resolved.module) return { entries: [], note: `封存源不可用：${resolved.error ?? '导入失败'}` }
    const mod = resolved.module
    const manifestPath = options.manifestPath ?? join(options.archiveRoot, 'manifest.jsonl')
    try {
      reader ??= mod.createManifestReader({ manifestPath, archiveRoot: options.archiveRoot })
      const records = reader()
      const result = mod.searchArchive(records, {
        query: words.join(' '),
        limit,
        contextLines: 0,
        maxLines: 24,
        options: { manifestPath, archiveRoot: options.archiveRoot },
      })
      const entries = []
      let current = null
      for (const line of result.display ?? []) {
        const head = /^==\s+(\S+)\s+·\s+(.*?)\s+·\s+命中\s+(\d+)\s+处/.exec(line)
        if (head) {
          if (current) entries.push(current)
          current = { loc: `封存段/${head[1]}`, snippet: '' }
          continue
        }
        const body = /^[> ]\s*\d+\|\s*(.*)$/.exec(line)
        if (body && current && current.snippet === '') current.snippet = clip(body[1], 90)
      }
      if (current) entries.push(current)
      return { entries: entries.slice(0, limit), note: result.hits === 0 ? '封存里没有这些词' : '' }
    } catch (error) {
      return { entries: [], note: `封存检索失败：${String(error?.message ?? error)}` }
    }
  }
}

export function walkMarkdown(root, limit = 400) {
  const out = []
  const stack = [root]
  while (stack.length > 0 && out.length < limit) {
    const dir = stack.pop()
    let items
    try {
      items = readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const item of items) {
      const full = join(dir, item.name)
      if (item.isDirectory()) {
        if (item.name === 'node_modules' || item.name.startsWith('.')) continue
        stack.push(full)
      } else if (item.name.toLowerCase().endsWith('.md')) {
        out.push(full)
        if (out.length >= limit) break
      }
    }
  }
  return out
}

/**
 * 规则原文索引（2026-11-12）：扫 `rulesDir` 下 `*.md`，只取标题层。
 *
 * 返回 `{ lines, entries, count, shown, tokens }`；目录没配或读不到就返回空，不抛。
 * `lines` 给稳定段，`entries` 给 soul_recall 第⑤源做定位——同一份数据两种用途，
 * 原文一个字都不复制进记忆库（伊纳 2026-11-12 定的单源原则）。
 */
export function readRulesIndex(dir, maxTokens = 120) {
  const empty = { lines: [], entries: [], count: 0, shown: 0, tokens: 0 }
  const base = asText(dir)
  if (base === '' || !existsSync(base)) return empty
  let names = []
  try {
    names = readdirSync(base).filter((name) => name.toLowerCase().endsWith('.md')).sort()
  } catch {
    return empty
  }
  const entries = []
  for (const name of names) {
    let text = ''
    try {
      const file = join(base, name)
      if (statSync(file).size > 400_000) continue
      text = readFileSync(file, 'utf8')
    } catch {
      continue
    }
    const all = text.replace(/^\uFEFF/, '').split(/\r?\n/)
    const h1 = all.find((line) => /^#\s+/.test(line))
    const sections = all
      .filter((line) => /^##\s+/.test(line))
      .map((line) => line.replace(/^##\s+/, '').replace(/（[^）]*\d{4}-\d{2}-\d{2}[^）]*）/g, '').trim())
      .filter((line) => line !== '')
      .slice(0, 2)
    // 文件自述摘要优先（2026-11-12）：规则文件可以在任意位置写一行 `> 摘要：…`，
    // 索引就用它，不再靠标题猜；没写才退回标题/小节。仍是单源——摘要也住在同一份文件里。
    const declared = text.match(/^>\s*摘要[:：]\s*(.+)$/m)
    const bare = name.replace(/\.md$/i, '')
    const title = (h1 ? h1.replace(/^#\s+/, '') : '')
      .replace(/（[^）]*\d{4}-\d{2}-\d{2}[^）]*）/g, '')
      .replace(/\([^)]*\d{4}-\d{2}-\d{2}[^)]*\)/g, '')
      .trim()
    const summary = (declared ? declared[1].trim() : '') || (title !== '' && title !== bare ? title : (sections.join('·') || bare))
    const cap = declared ? 34 : 26
    entries.push({ name: bare, file: name, title: title || bare, sections, line: `- ${bare}：${clip(summary, cap)}` })
  }
  const lines = []
  let tokens = 0
  for (const entry of entries) {
    const next = estimateTokens([...lines, entry.line].join('\n'))
    if (next > maxTokens) break
    lines.push(entry.line)
    tokens = next
  }
  return { lines, entries, count: entries.length, shown: lines.length, tokens }
}

/**
 * 第⑤源：规则原文（2026-11-12）。与笔记源同一形状，只是目录固定、只读。
 * 命中给 `rules/<文件名>:<行号>`，片段仍走 snippetAround，不整段回灌。
 */
export function searchRules(options, words, limit) {
  if (asText(options.rulesDir) === '') return { entries: [], note: '未配置规则目录' }
  if (!existsSync(options.rulesDir)) return { entries: [], note: '规则目录不存在' }
  let names = []
  try {
    names = readdirSync(options.rulesDir).filter((name) => name.toLowerCase().endsWith('.md')).sort()
  } catch {
    return { entries: [], note: '规则目录读不了' }
  }
  const entries = []
  for (const name of names) {
    let text = ''
    try {
      const file = join(options.rulesDir, name)
      if (statSync(file).size > 400_000) continue
      text = readFileSync(file, 'utf8')
    } catch {
      continue
    }
    if (!hitAll(text, words)) continue
    const lines = text.split(/\r?\n/)
    const index = lines.findIndex((line) => hitAll(line, words))
    entries.push({
      loc: `rules/${name}:${index >= 0 ? index + 1 : 1}`,
      snippet: snippetAround(index >= 0 ? lines[index] : text, words),
    })
    if (entries.length >= limit) break
  }
  return { entries, note: entries.length === 0 ? '规则原文里没有这些词' : '' }
}

/* 2026-12-02：笔记每次检索都把目录里所有 md 重读一遍（实测 25ms，占 soul_recall CPU 的两成）。
   按 path+mtime+size 缓存正文：文件变了 mtime 变，自动重读；上限 400 份防胀。 */
const noteTextCache = new Map()

function readNoteText(file) {
  try {
    const st = statSync(file)
    if (st.size > 400_000) return null
    const key = `${file}\u0000${st.mtimeMs}:${st.size}`
    const hit = noteTextCache.get(key)
    if (hit !== undefined) return hit
    const text = readFileSync(file, 'utf8')
    if (noteTextCache.size > 400) noteTextCache.clear()
    noteTextCache.set(key, text)
    return text
  } catch {
    return null
  }
}

export function searchNotes(options, words, limit) {
  if (!existsSync(options.notesDir)) return { entries: [], note: '笔记目录不存在' }
  const files = walkMarkdown(options.notesDir)
  const entries = []
  for (const file of files) {
    // 场景卡目录在 notesDir 下面，但它有独立的第⑥源；这里排除，免得同一张卡
    // 在「③ 笔记」里再出现一遍（草案文件也会被带出来）。
    if (/(^|[\\/])scene-cards[\\/]/i.test(relative(options.notesDir, file))) continue
    const text = readNoteText(file)
    if (text === null) continue
    if (!hitAll(text, words)) continue
    const lines = text.split(/\r?\n/)
    const index = lines.findIndex((line) => hitAll(line, words))
    const lineNo = index >= 0 ? index + 1 : 1
    entries.push({
      loc: `${relative(options.notesDir, file).split(sep).join('/')}:${lineNo}`,
      snippet: snippetAround(index >= 0 ? lines[index] : text, words),
    })
    if (entries.length >= limit) break
  }
  return { entries, note: entries.length === 0 ? '笔记里没有这些词' : '' }
}

/**
 * 第⑥源：场景卡（2026-11-29）。日记写的时候顺手挂的概念/动作卡。
 * 解决「概念词原文里不出现」：查询只认卡上的概念与动作，命中后回卡上的原文指针。
 * 卡格式固定：`### 日期 · 标题` + `- 概念：…` + `- 动作：…` + `- 原文：…`。
 */
export function searchSceneCards(options, words, limit, queryText = '') {
  const dir = asText(options.sceneCardsDir)
  if (dir === '') return { entries: [], note: '未配置场景卡目录' }
  if (!existsSync(dir)) return { entries: [], note: '场景卡目录不存在' }
  /* 2026-12-01：时间窗只改排序（窗内优先），不会把窗外的卡整批抹掉。 */
  const window = parseTimeWindow(queryText, Number(options.now) || Date.now())
  const files = walkMarkdown(dir)
  const scored = []
  /* 2026-12-01：一天可以有多张卡。id 直接拿日期会撞冷却键，
     同一天的第二张起用 `日期#2`，注入时也看得出是同日另一张。 */
  const dateSeen = new Map()
  for (const file of files) {
    if (/草案|draft/i.test(relative(dir, file))) continue
    let text
    try {
      if (statSync(file).size > 400_000) continue
      text = readFileSync(file, 'utf8')
    } catch {
      continue
    }
    const blocks = text.split(/^### /m).slice(1)
    /* 2026-12-05 真 bug：这行曾用 `const queryText` 遮蔽了函数参数。
       长问句经 wordsOf 只保留 3 个最长词，「拳交」这种关键概念会被截掉，
       概念直命中就永远打不中。有原句就用原句，没有才退回词表。 */
    const queryLower = (asText(queryText) || words.join(' ')).toLowerCase()
    for (const block of blocks) {
      const first = block.split(/\r?\n/, 1)[0].trim()
      const date = (first.match(/^\d{4}-\d{2}-\d{2}/) || [''])[0]
      const concepts = (block.match(/^- 概念：(.+)$/m) || [])[1] || ''
      const actions = (block.match(/^- 动作：(.+)$/m) || [])[1] || ''
      /* 2026-12-01：卡里本来就写着「原文：vault/self/<日期>.md §时刻」。
         注入时把它带出来——浮出来的记忆必须能当场指回原文，不然只是我说的。 */
      const anchor = ((block.match(/^- 原文：(.+)$/m) || [])[1] || '').trim()
      /* id 已经是日期，标题里再带一遍就成了「2026-11-01 · 2026-11-01 · …」。 */
      const title = first.replace(/^\d{4}-\d{2}-\d{2}\s*·\s*/, '')
      const seq = (dateSeen.get(date) ?? 0) + 1
      dateSeen.set(date, seq)
      const cardId = date && seq > 1 ? `${date}#${seq}` : date
      const cardText = `${first} ${concepts} ${actions}`.toLowerCase()
      /**
       * 双向匹配：查询词出现在卡里（整词命中）+ 卡上的概念/动作词出现在查询里
       * （「第一次拳交」→ 卡上的「拳交」）。后者是概念词义延伸的关键，
       * 否则原文不出现「拳交」就永远查不到。
       */
      /**
       * 中文没有空格，整词 hitAll 会把「第一次拳交」当成一个词，永远命中不了
       * 「第一次整只手（拳交）」。这里用查询的二元字覆盖卡面：
       * 命中的 bigram 越多越靠前，「第一次拳交」就会落到同时含「第一次」和「拳交」的卡。
       */
      /**
       * 概念词直命中（2026-11-30）：卡上 `概念：` / `动作：` 是人工标的检索入口，
       * 查询里出现任一词就算命中，不再被整句 bigram 覆盖率稀释。
       * 例：「小汐还记得第一次拳交的情景吗？」含「拳交」→ 命中 11-01 那张卡。
       */
      /**
       * 2026-12-01 真 bug：以前是 `${concepts} ${actions}` 拼起来再切，
       * 概念行和动作行之间没有分隔符，最后那个概念词会跟整段动作粘成一个词
       * （「扩张 纳陪看 knockout …」），于是每张卡最后一个概念永远命不中。
       */
      const conceptWords = [concepts, actions]
        .flatMap((line) => String(line).split(/[\/／|｜、,，→]+/))
        .map((s) => s.trim().toLowerCase())
        .filter((s) => s.length >= 2)
      let conceptHit = 0
      /** 命中的概念/动作词（2026-12-01）：注入层据此做词级冷却，避免同一个词反复拖同一张卡。 */
      const matchedWords = []
      for (const word of conceptWords) {
        if (queryLower.includes(word)) {
          conceptHit += word.length
          matchedWords.push(word)
        }
      }

      /**
       * 分句覆盖（2026-11-30）：query 常是一整段话，概念只占一小块。
       * 按标点切成分句后逐句算 bigram 覆盖，取最佳的一句做分母，避免被整句稀释。
       */
      const clauseBest = () => {
        let best = 0
        for (const clause of queryLower.split(/[，。！？；、\n\r]+/)) {
          const cl = clause.trim()
          if (cl.length < 2) continue
          const grams = new Set()
          for (let i = 0; i < cl.length - 1; i += 1) {
            const bg = cl.slice(i, i + 2)
            if (!/\s/.test(bg)) grams.add(bg)
          }
          if (grams.size === 0) continue
          let hit = 0
          for (const bg of grams) if (cardText.includes(bg)) hit += 1
          best = Math.max(best, hit / grams.size)
        }
        return best
      }

      const bigrams = new Set()
      for (let i = 0; i < queryLower.length - 1; i += 1) {
        const bg = queryLower.slice(i, i + 2)
        if (!/\s/.test(bg)) bigrams.add(bg)
      }
      let cover = 0
      for (const bg of bigrams) if (cardText.includes(bg)) cover += 1
      // 只沾一个二元字（比如「第一」来自「回来第一句」）不算命中：
      // 要求查询的二元字至少六成落在卡面上，越长越严。
      const wholeRatio = bigrams.size === 0
        ? (queryLower && cardText.includes(queryLower) ? 1 : 0)
        : cover / bigrams.size
      const coverRatio = Math.max(wholeRatio, clauseBest())
      const hitOk = conceptHit > 0 || (cover > 0 && coverRatio >= 0.6)
      if (!hitOk) continue
      const win = inWindow(date, window)
      scored.push({
        score: cover * 2 + conceptHit,
        cover,
        conceptHit,
        coverRatio,
        entry: {
          loc: `场景卡/${relative(dir, file).split(sep).join('/')}#${date || first.slice(0, 24)}`,
          /* 锚点排在动作前面：renderRecall 只给 120 字，宁可动作被截，
             也不能把「原文」截掉。 */
          snippet: clip(
            `${title}｜${concepts ? '概念：' + concepts + '｜' : ''}${anchor ? '原文：' + anchor + '｜' : ''}${actions ? '动作：' + actions : ''}`,
            260,
          ),
          anchor,
          /* 场景卡整块（标题｜概念｜原文｜动作）约 170 字，默认 120 会切掉锚点或动作。 */
          maxChars: 180,
          id: cardId,
          card: block.trim(),
          cover,
          coverRatio,
          conceptHit,
          matchedWords,
          inWindow: win === true,
          score: cover * 2 + conceptHit,
        },
      })
    }
  }
  /* 窗内哪怕只有一张，也先把它排前面；窗内一张都没有就退回全量，绝不装失忆。 */
  const inWindowHits = window ? scored.filter((item) => item.entry.inWindow) : []
  const pool = inWindowHits.length > 0 ? inWindowHits : scored
  pool.sort((a, b) => b.score - a.score || b.cover - a.cover)
  const entries = pool.slice(0, limit).map((item) => item.entry)
  const note = entries.length === 0
    ? '场景卡里没有这些词'
    : window && inWindowHits.length === 0
      ? `时间窗内没有卡（${window.label}），退回全量`
      : ''
  return { entries, note, window }
}

/**
 * 从候选里挑一张要注入的卡（2026-12-01）。
 *
 * 两条冷却都在这里生效，且都是「让位」不是「丢弃」：
 * - 卡级：同一张卡刚注入过 → 跳过，选下一张，而不是整轮不注入；
 * - 词级：这次命中的概念词刚用过 → 优先让给带新词的卡，实在没有才回头。
 */
export function pickSceneEntry(entries, opts = {}) {
  const cdMs = Number(opts.cooldownMs) || 0
  const now = Number(opts.now) || Date.now()
  const cardCooled = opts.cardCooled instanceof Map ? opts.cardCooled : new Map()
  const termCooled = opts.termCooled instanceof Map ? opts.termCooled : new Map()
  const isCooling = (map, key) => cdMs > 0 && now - (Number(map.get(key)) || 0) < cdMs
  const acceptable = (item) => (item.conceptHit ?? 0) > 0
    || ((item.coverRatio ?? 0) >= 0.6 && (item.cover ?? 0) > 0)
  const pool = (Array.isArray(entries) ? entries : [])
    .filter(acceptable)
    .filter((item) => !isCooling(cardCooled, item.id))
  const fresh = pool.find((item) => (item.matchedWords ?? []).some((w) => !isCooling(termCooled, w)))
  return fresh ?? pool[0] ?? null
}

/**
 * 第四源：soul-index 原文库（全量会话原文，2026-11-01 接入）。
 * 现跑 query.py --json；失败只返回 note，不拖累其余三源。
 *
 * 熔断（2026-11-24 第九刀）：python 缺失/query.py 坏了时，原先每次 soul_recall 都要
 * 白等满 15 秒超时。现在失败按指数退避熔断（1min → 5min → 15min，上限 15min），
 * 熔断期内直接返回 note 不 spawn；成功一次立即复位。
 */
const indexCircuit = { fails: 0, openUntil: 0, lastNote: '' }
export function resetIndexCircuit() { indexCircuit.fails = 0; indexCircuit.openUntil = 0; indexCircuit.lastNote = '' }
export function indexCircuitState() { return { ...indexCircuit, open: Date.now() < indexCircuit.openUntil } }
const INDEX_BACKOFF_MS = [60_000, 300_000, 900_000]

function tripIndexCircuit(note) {
  indexCircuit.fails += 1
  const wait = INDEX_BACKOFF_MS[Math.min(indexCircuit.fails - 1, INDEX_BACKOFF_MS.length - 1)]
  indexCircuit.openUntil = Date.now() + wait
  indexCircuit.lastNote = note
}

export function searchIndexSource(options, words, limit) {
  if (Date.now() < indexCircuit.openUntil) {
    const left = Math.ceil((indexCircuit.openUntil - Date.now()) / 1000)
    return Promise.resolve({ entries: [], note: `原文库熔断中（${left}s 后重试）：${indexCircuit.lastNote}` })
  }
  const dir = options.soulIndexDir
  const script = join(dir, 'query.py')

  // 1.0（2026-11-26）：先走进程内检索，不再必须 Python。
  // 只要宿主注册了 sqlite 驱动、库文件在，这条路就通——非 Node 宿主也能查原文。
  // 走不通（无驱动 / 库不在 / SQL 报错）才退回原来的 spawn query.py。
  const direct = searchSoulIndex({
    dbPath: options.soulIndexDb || join(dir, 'out', 'soul.db'),
    dictPath: join(dir, 'dict.json'),
    query: words.join(' '),
    limit,
  })
  if (direct.ok) {
    resetIndexCircuit()
    return Promise.resolve({
      entries: direct.entries.map((r) => ({
        loc: r.when + ' ' + String(r.sid || '').slice(-8) + '#' + r.seq,
        snippet: r.snippet,
        role: r.role,
      })),
      // 本层只读：索引旧了不主动刷（刷新归 turn/end 的 auto-sync），但必须说出来——
      // 不说的话，查到的是旧库也看不出来，比查不到更糟。
      note: direct.note || (direct.stale ? '原文库索引可能落后：最近一条比当前时间早 30 分钟以上' : ''),
      stale: direct.stale === true,
    })
  }

  return new Promise((resolve) => {
    if (!existsSync(script)) return resolve({ entries: [], note: '原文库脚本不在' })
    let child
    try {
      child = spawnProcess(options.soulIndexPython || (platform() === 'win32' ? 'python' : 'python3'), [script, words.join(' '), String(limit), '--json'], {
        cwd: dir, windowsHide: true, env: { ...envAll(), SOUL_INDEX_NO_SYNC: '1' },
      })
    } catch (e) {
      const note = '原文库启动失败：' + (e?.message || e)
      tripIndexCircuit(note)
      return resolve({ entries: [], note })
    }
    let out = ''
    let err = ''
    let done = false
    const finish = (value) => { if (!done) { done = true; clearTimeout(timer); resolve(value) } }
    const timer = setTimeout(() => { try { child.kill() } catch { /* 忽略 */ } tripIndexCircuit('原文库超时'); finish({ entries: [], note: '原文库超时' }) }, 15000)
    child.stdout?.on('data', (d) => { out += d })
    child.stderr?.on('data', (d) => { err += d })
    child.on('error', (e) => { const note = '原文库不可用：' + (e?.message || e); tripIndexCircuit(note); finish({ entries: [], note }) })
    child.on('close', (code) => {
      if (code !== 0) { const note = '原文库退出 ' + code + (err ? '：' + clip(err, 80) : ''); tripIndexCircuit(note); return finish({ entries: [], note }) }
      try {
        const rows = JSON.parse(out.trim() || '[]')
        resetIndexCircuit()
        finish({
          entries: rows.slice(0, limit).map((r) => ({ loc: r.when + ' ' + String(r.sid || '').slice(-8) + '#' + r.seq, snippet: r.snippet, role: r.role })),
          note: rows.length === 0 ? '原文库里没有这些词' : '',
        })
      } catch {
        tripIndexCircuit('原文库输出解析失败')
        finish({ entries: [], note: '原文库输出解析失败' })
      }
    })
  })
}

/**
 * 三源检索并压成 ≤1200 字符的文本（§3.2）。超限时截断并注明「还有 N 条未显示」。
 */
/**
 * 检索源注册制（§B）：memory / sealed / notes / index 四项。
 * 每项 `{ id, enabled, search }`；没配置的源不注册（返回「未配置（跳过）」的空结果），
 * 单个源抛错只写 note，不拖累其余源。
 */
export function createRecallSources(config) {
  const backend = createMemoryBackend(config)
  /**
   * 混合重排（2026-11-07）：向量编码放在外部可选模块里，插件不背 95MB 模型和 transformers 依赖。
   * 找不到模块、模型加载失败、编码抛错，一律退回纯 BM25；重排只是加分项，不能把原有召回搞挂。
   */
  let recallerPromise = null
  const recallForHybrid = async (query, limit) => {
    if (recallerPromise === null) {
      recallerPromise = (async () => {
        const spec = asText(config.embedModule)
        if (spec === '') return null
        const resolved = await resolveSealedModule({ sealedModule: spec })
        if (!resolved.module || typeof resolved.module.createVectorRecall !== 'function') {
          console.error(`[soulweave] 向量模块不可用：${resolved.error ?? '缺少 createVectorRecall'}，召回退回 BM25`)
          return null
        }
        return resolved.module.createVectorRecall({
          dbPath: backend.dbPath,
          modelDir: asText(config.embedModelDir) || undefined,
          cachePath: asText(config.embedCachePath) || undefined,
        })
      })().catch((error) => {
        console.error(`[soulweave] 向量模块初始化失败：${String(error?.message ?? error)}，召回退回 BM25`)
        return null
      })
    }
    const instance = await recallerPromise
    if (!instance) throw new Error('vector recall unavailable')
    return instance.recall(query, limit)
  }
  const memorySearch = config.hybridSearch === true
    ? createHybridSearch({ search: (query, limit) => backend.search(query, limit), recall: recallForHybrid })
    : (query, limit) => backend.search(query, limit)
  // 2026-11-24 魂织第一刀：meow 后端时再读同一个库里 soul_remember 写的 memories 表。
  // 两个池子同库不同表，按 loc 去重；builtin 后端本身读的就是这张表，不重复读。
  /**
   * 2026-12-02：矩阵层（summary + approved 命题）以前只接在宿主注入里，
   * soul_recall 的「① 记忆库」完全够不着。这里并进来：矩阵命中排前，旧后端补位。
   */
  const matrixRecall = async (query, limit) => {
    const dbPath = asText(config.memoryDbPath)
    if (!dbPath || !existsSync(dbPath)) return null
    try {
      return await searchMatrixRecall(dbPath, query, limit, {})
    } catch (error) {
      console.error(`[soulweave] 矩阵召回失败：${String(error?.message ?? error)}`)
      return null
    }
  }
  const mergeMatrix = (primary, matrix, limit) => {
    const entries = []
    const seen = new Set()
    for (const entry of [...(matrix?.entries ?? []), ...(primary?.entries ?? [])]) {
      const key = String(entry?.id ?? entry?.loc ?? '')
      if (!key || seen.has(key)) continue
      seen.add(key)
      entries.push(entry)
    }
    const primaryCount = (primary?.entries ?? []).length
    const note = matrix?.entries?.length
      ? `${matrix.note}${primaryCount ? ` · 旧库补 ${primaryCount} 条` : ''}`
      : primary?.note || ''
    return { ...(primary ?? {}), entries: entries.slice(0, Math.max(limit, 1)), note }
  }
  const memoryBoth = async (query, limit) => {
    const [primaryRaw, matrix] = await Promise.all([memorySearch(query, limit), matrixRecall(query, limit)])
    const primary = matrix ? mergeMatrix(primaryRaw, matrix, limit) : primaryRaw
    if (config.memoryBackend === 'builtin') {
      // 第三刀：旧 meow 库只读挂载，双读比对。新池优先，旧库只补位、不改写。
      if (typeof backend.legacySearch !== 'function') return primary
      const legacy = await backend.legacySearch(query, limit)
      if (!legacy || !Array.isArray(legacy.entries) || legacy.entries.length === 0) return primary
      const seen = new Set((primary.entries ?? []).map((entry) => String(entry.loc)))
      const extra = legacy.entries
        .filter((entry) => !seen.has(String(entry.loc)))
        .slice(0, Math.max(1, Math.ceil(limit / 2)))
        .map((entry) => ({ ...entry, loc: `旧库/${String(entry.loc)}` }))
      if (extra.length === 0) return primary
      const primaryTop = (primary.entries ?? []).slice(0, Math.max(limit - extra.length, 0))
      return { entries: [...primaryTop, ...extra].slice(0, Math.max(limit, 1)), note: primary.note || '' }
    }
    if (!existsSync(config.memoryDbPath)) return primary
    // builtin.search 对字符串按「整串一个词」匹配，这里必须先拆成词，否则永远空命中。
    const words = String(query ?? '').split(/\s+/).filter(Boolean)
    const extra = builtinMemory.search(config.memoryDbPath, words, limit)
    if (!Array.isArray(extra.entries) || extra.entries.length === 0) return primary
    const seen = new Set((primary.entries ?? []).map((entry) => String(entry.loc)))
    // 双读阶段新库优先：至少给 memories 表 ceil(limit/2) 个位置，
    // 否则 meow 一次就占满 limit，新写的永远露不出来。
    const extraTop = extra.entries.filter((entry) => !seen.has(String(entry.loc))).slice(0, Math.max(1, Math.ceil(limit / 2)))
    const primaryTop = (primary.entries ?? []).slice(0, Math.max(limit - extraTop.length, 0))
    return {
      entries: [...extraTop, ...primaryTop].slice(0, Math.max(limit, 1)),
      note: primary.note || extra.note || '',
    }
  }
  const archiveSearch = asText(config.sealedModule)
    ? createArchiveSearch({ ...config, manifestPath: join(config.archiveRoot, 'manifest.jsonl') })
    : null
  return [
    {
      /* 2026-12-02：句级原文兜底——记得关键词时直接落到原话，不靠摘要改写。
         放在第一位：工具调用要的是「找得回来」，预算不够时先保它。 */
      id: 'sent',
      label: '⑦ 原文句',
      enabled: Boolean(asText(config.memoryDbPath)) && existsSync(asText(config.memoryDbPath)),
      search: async (words, n) => {
        let db = null
        try {
          db = openReadonly(asText(config.memoryDbPath))
          return searchSentences(db, words.join(' '), { limit: n })
        } catch (error) {
          return { entries: [], note: `原文句检索失败：${String(error?.message ?? error)}` }
        } finally {
          closeQuietly(db)
        }
      },
    },
    {
      id: 'memory',
      label: '① 记忆库',
      enabled: true,
      search: (words, n) => memoryBoth(words.join(' '), n),
    },
    {
      id: 'archive',
      label: '② 封存段',
      enabled: Boolean(archiveSearch),
      search: (words, n) => archiveSearch(words, n),
    },
    {
      id: 'notes',
      label: '③ 笔记',
      enabled: true,
      search: (words, n) => searchNotes(config, words, n),
    },
    {
      id: 'scenes',
      label: '⑥ 场景卡',
      enabled: Boolean(asText(config.sceneCardsDir)),
      search: (words, n) => searchSceneCards(config, words, n),
    },
    {
      id: 'rules',
      label: '⑤ 规则原文',
      enabled: Boolean(asText(config.rulesDir)),
      search: (words, n) => searchRules(config, words, n),
    },
    {
      id: 'index',
      label: '④ 原文库',
      enabled: Boolean(asText(config.soulIndexDir)),
      search: (words, n) => searchIndexSource(config, words, n),
    },
  ]
}

/* 2026-12-02 分层召回：Node 是单线程，7 个源 `Promise.all` 只是并行 I/O，CPU 活儿是相加的
   （实测各源 p50 加总 124ms ≈ 实测总耗时）。所以按「先指针层、再主体层、最后散文兜底层」
   分段跑，命中够硬就停。

   停的条件（纳定的，不走权重）：
   - 高置信 = 查询的每个词都出现在命中正文里（覆盖 1.0）；
   - 低置信 = 覆盖 ≥ 0.5；
   - 高置信 ≥ 1 条，或低置信 ≥ 2 条 → 停，不再深查。
   宁可多跑一层，不拿「像」当「是」。 */
export const RECALL_TIERS = {
  a: ['scenes', 'rules', 'index'],
  b: ['sent', 'memory'],
  c: ['archive', 'notes'],
}

export function hitConfidence(entry, words = []) {
  const text = String(entry?.content || entry?.snippet || '').toLowerCase()
  if (!text || !words.length) return 0
  const matched = words.filter((word) => text.includes(String(word).toLowerCase())).length
  return matched / words.length
}

export function tierStop(entries = [], words = []) {
  /* 低置信不能只看比例：两字查询里命中「封存」漏掉「manifest」，比例也是 0.5，
     但漏掉的是最具体的那个词——这种只能算噪声，不能拿来早停。
     所以低置信要求「覆盖 ≥ 0.5 且命中了查询里最长的那个词」。 */
  const anchor = words.reduce((longest, word) => (String(word).length > String(longest).length ? word : longest), '')
  let high = 0
  let low = 0
  /* 长查询里要求「每个词都出现」几乎做不到（摘要被截 160 字、查询常带虚词），
     实测 34 条只停 5 条，等于没做。所以长查询按 0.75 覆盖 + 命中锚点算高置信；
     两个词以内的查询仍然要求全中——否则「命中一个」就停太冒险。 */
  const highNeed = words.length >= 3 ? 0.75 : 1
  for (const entry of entries) {
    const confidence = hitConfidence(entry, words)
    const text = String(entry?.content || entry?.snippet || '').toLowerCase()
    const anchorHit = Boolean(anchor) && text.includes(String(anchor).toLowerCase())
    if (confidence >= highNeed && (words.length <= 2 || anchorHit)) {
      high += 1
      continue
    }
    if (confidence < 0.5) continue
    if (anchorHit) low += 1
  }
  return { high, low, stop: high >= 1 || low >= 2, reason: high >= 1 ? '高置信' : low >= 2 ? '多条低置信' : '' }
}

/* 2026-12-02 状态层：问「未结/待办」只读 todos 表，不从记忆正文里推断。
   以前「未结 2 条 → soul_recall('未结')」落到的是文本检索：摘要里正好有「未结」
   两个字才碰巧命中。现在这一句直接查状态表，带回 id / 项目 / 截止。 */
export const TODO_QUERY_RE = /(未结|待办|待做|没做完|todo)/i

export function listPendingTodos(dbPath, limit = 5) {
  const path = asText(dbPath)
  if (!path || !existsSync(path)) return { rows: [], note: '未配置记忆库' }
  try {
    return { rows: builtinMemory.listTodos(path, { status: 'pending', limit }), note: '' }
  } catch (error) {
    return { rows: [], note: `读待办失败：${String(error?.message ?? error)}` }
  }
}

function renderTodoRecall(rows, note) {
  const lines = [`【soul_recall · 未结】${rows.length} 条（只读 todo 表）${note ? ` · ${note}` : ''}`]
  for (const row of rows) {
    const due = asText(row.due) ? asText(row.due).slice(0, 10) : '无截止'
    lines.push(`- ${row.id} · ${asText(row.project) || '全局'} · ${row.content} · 截止 ${due}`)
  }
  if (rows.length === 0) lines.push('（没有未结。要记一条：soul_remember todo=true）')
  return lines.join('\n')
}

export function createRecall(options = {}) {
  const config = normalizeConfig(options)
  const sources = createRecallSources(config)

  return async function recall({ query, limit, zone, tags } = {}) {
    const words = wordsOf(query)
    const wantedTags = (Array.isArray(tags) ? tags : asText(tags) ? asText(tags).split(/[,，、\s]+/) : [])
      .map((tag) => asText(tag))
      .filter(Boolean)
    const zoneWanted = asText(zone)
    // 待办 A：带了 zone / tags 就先在分区里过滤，再走分区打分；结果带 zone 与 tags。
    if (zoneWanted || wantedTags.length > 0) {
      const found = searchZones(scanZones(config.memoryRoot), {
        query: words.join(' '),
        zone: zoneWanted,
        tags: wantedTags,
        limit: asInt(limit, config.recallLimit, 1, 5),
      })
      const lines = [`【soul_recall · 分区】${zoneWanted || '全部'}${wantedTags.length ? ` · tags=${wantedTags.join('+')}` : ''}`]
      if (found.note) lines.push(found.note)
      for (const entry of found.entries) {
        lines.push(`- ${entry.zone}/${entry.title}${entry.tags.length ? ` [${entry.tags.join(',')}]` : ''} · ${entry.snippet}`)
      }
      const text = lines.join('\n').slice(0, RECALL_MAX_CHARS)
      return {
        ok: true,
        text,
        sources: { memory: found.entries.length, archive: 0, notes: 0, scenes: 0, index: 0, rules: 0 },
        active: ['zone'],
        hits: found.entries.map((entry) => ({ zone: entry.zone, title: entry.title, tags: entry.tags, snippet: entry.snippet })),
        truncated: false,
      }
    }
    if (words.length === 0) {
      return {
        ok: false,
        text: 'soul_recall: query 不能为空',
        sources: { memory: 0, archive: 0, notes: 0, scenes: 0, index: 0, rules: 0 },
        active: sources.filter((source) => source.enabled).map((source) => source.id),
        truncated: false,
      }
    }
    /* 状态层（2026-12-02）：未结/待办只从 todo 表来，不由记忆推断。 */
    if (TODO_QUERY_RE.test(asText(query))) {
      const cap = asInt(limit, config.recallLimit, 1, 20)
      const { rows, note } = listPendingTodos(asText(config.memoryDbPath), Math.max(cap, 20))
      const rest = words.filter((word) => !TODO_QUERY_RE.test(word))
      const hitRows = rest.length > 0
        ? rows.filter((row) => rest.some((word) => asText(row.content).toLowerCase().includes(word.toLowerCase())))
        : rows
      const shown = hitRows.slice(0, cap)
      return {
        ok: true,
        text: renderTodoRecall(shown, note),
        sources: { memory: 0, archive: 0, notes: 0, scenes: 0, index: 0, rules: 0, todo: shown.length },
        active: ['todo'],
        hits: shown.map((row) => ({ zone: 'todo', title: asText(row.content), tags: [], snippet: `${row.id}${row.due ? ` · 截止 ${asText(row.due).slice(0, 10)}` : ''}` })),
        truncated: hitRows.length > shown.length,
      }
    }
    const n = asInt(limit, config.recallLimit, 1, 5)
    const resultById = new Map()
    /* 未配置的源先落好「未配置」，否则被分层跳过时会误报成「未深查」。 */
    for (const source of sources) {
      if (!source.enabled) resultById.set(source.id, { entries: [], note: '未配置（跳过）' })
    }
    const tierOf = (id) => (RECALL_TIERS.a.includes(id) ? 'a' : RECALL_TIERS.b.includes(id) ? 'b' : 'c')
    const runTier = async (tier) => {
      const targets = sources.filter((source) => tierOf(source.id) === tier)
      await Promise.all(
        targets.map(async (source) => {
          if (!source.enabled) {
            resultById.set(source.id, { entries: [], note: '未配置（跳过）' })
            return
          }
          try {
            resultById.set(source.id, await source.search(words, n))
          } catch (error) {
            resultById.set(source.id, { entries: [], note: `源失败：${String(error?.message ?? error)}` })
          }
        }),
      )
      return targets.flatMap((source) => resultById.get(source.id)?.entries || [])
    }
    const tierALedger = await runTier('a')
    const stopA = tierStop(tierALedger, words)
    let stopped = ''
    if (stopA.stop) {
      stopped = `指针层${stopA.reason}`
    } else {
      const tierBLedger = await runTier('b')
      const stopB = tierStop(tierBLedger, words)
      if (stopB.stop) stopped = `主体层${stopB.reason}`
      else await runTier('c')
    }
    const results = sources.map(
      (source) => resultById.get(source.id) || { entries: [], note: stopped ? `分层早停（${stopped}已命中，未深查）` : '未查' },
    )
    const blocks = sources.map((source, index) => ({ id: source.id, label: source.label, result: results[index] }))
    const header = `【soul_recall】${words.join(' ')}`
    const lines = [header]
    let dropped = 0
    let chars = header.length + 1
    const counts = { memory: 0, archive: 0, notes: 0, scenes: 0, index: 0, rules: 0 }
    for (const block of blocks) counts[block.id] = block.result.entries.length
    for (const block of blocks) {
      const head = `${block.label}（${block.result.entries.length} 条）${block.result.note ? ` · ${block.result.note}` : ''}`
      if (chars + head.length + 1 > RECALL_MAX_CHARS) {
        dropped += block.result.entries.length
        continue
      }
      lines.push(head)
      chars += head.length + 1
      for (const entry of block.result.entries) {
        const mark = ''
        /* 2026-12-02：fact_edge 邻居先展示 why 再展示正文，读的人能自己判断够不够。 */
        const related =
          Array.isArray(entry.related) && entry.related.length
            ? `｜相关：${entry.related.map((item) => `${item.why}→${item.snippet}`).join('；')}`
            : ''
        const line = `- ${entry.loc}${mark} · ${entry.snippet}${entry.origin ? `｜原文：${entry.origin}` : ''}${related}`
        if (chars + line.length + 1 > RECALL_MAX_CHARS) {
          dropped += 1
          continue
        }
        lines.push(line)
        chars += line.length + 1
      }
    }
    if (dropped > 0) lines.push(`（还有 ${dropped} 条未显示；缩小检索词或用原工具看全）`)
    const text = lines.join('\n').slice(0, RECALL_MAX_CHARS)
    return {
      ok: true,
      text,
      sources: counts,
      active: blocks.filter((block, index) => sources[index].enabled).map((block) => block.id),
      truncated: dropped > 0,
    }
  }
}

/**
 * §7 soul_persist：把「被使用者明确纠正过」的 lesson 追加到 soul.md 第四节。
 * 只追加、不重写前三节；默认 preview，append 时才落盘并先备份。
 */
export function createPersist(config) {
  return async function persist(args = {}) {
    const mode = args?.mode === 'append' ? 'append' : 'preview'
    const limit = Math.min(Math.max(Number(args?.limit ?? 10) || 10, 1), 20)
    const md = readFileSync(config.soulPath, 'utf8')
    if (!md.includes('## 反哺') && !md.includes('## 反哺记录')) {
      return { ok: false, mode, added: 0, pending: 0, text: 'soul.md 缺少「## 反哺」节（旧名「反哺记录」也认），未写入' }
    }
    const seen = new Set()
    for (const m of md.matchAll(/（([0-9a-z]{8})/g)) seen.add(m[1])

    // 2026-11-03 开源化：记忆读取统一走 backend（builtin / meow / none 都能给出 lesson）
    const backend = createMemoryBackend(config)
    const rows = backend.listCorrectedLessons(500)

    const pending = rows.filter((row) => !seen.has(String(row.id).slice(0, 8)))
    const take = pending.slice(0, limit)
    const fmt = (row) => {
      let t = String(row.title ?? '').replace(/^关于：/, '').trim()
      if (!t) t = String(row.content ?? '').split(/[。；;！!？?\n]/)[0]
      t = t.replace(/\s+/g, ' ').trim()
      if (t.length > 46) t = t.slice(0, 46) + '…'
      const proj = row.project && row.project !== '全局' ? ` · ${row.project}` : ''
      const day = new Date(Number(row.created_at)).toLocaleDateString('sv-SE')
      return `- [${day}] ${t}（${String(row.id).slice(0, 8)}${proj}）`
    }
    const lines = take.map(fmt)

    if (mode !== 'append' || lines.length === 0) {
      const head = lines.length === 0
        ? `【soul_persist · 预览】没有待追加的条目（corrected=1 且 active 共 ${rows.length} 条，都已在反哺记录里）`
        : `【soul_persist · 预览】待追加 ${pending.length} 条，本次显示 ${lines.length} 条；确认后传 { mode: "append" } 才落盘`
      return { ok: true, mode, added: 0, pending: pending.length, text: [head, ...lines].join('\n') }
    }

    const backup = `${config.soulPath}.bak-persist-${Date.now()}`
    writeFileSync(backup, md, 'utf8')
    const next = md.replace(/\s*$/, '\n') + lines.join('\n') + '\n'
    writeFileSync(config.soulPath, next, 'utf8')
    const head = `【soul_persist · 已追加】${lines.length} 条（待追加剩 ${pending.length - lines.length} 条）；备份 ${backup}`
    return { ok: true, mode, added: lines.length, pending: pending.length - lines.length, text: [head, ...lines].join('\n') }
  }
}

