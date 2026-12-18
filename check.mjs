#!/usr/bin/env node
// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * dsh-soul 自测（MVP）。对应交办单 §8 的断言 1–4、11，另加三条本地加固。
 * 全部用自建靶子（%TEMP% 下一次性目录 + 临时 SQLite 库），不碰真实会话与真实库（§9.8）。
 *
 * 复跑：node check.mjs（夹具路径一律 os.tmpdir() 派生，不指向任何本机目录）
 */
import './io-node.mjs'
import './storage/node-sqlite.mjs'

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, utimesSync, writeFileSync, appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

/** 一次性夹具工作区：从 tmpdir 派生，绝不写本机真实目录。 */
const FIXTURE_WS = join(tmpdir(), 'dsh-soul-check-ws')

import {
  createTools,
  createTier,
  createSoulIndexSyncTrigger,
  apply,
} from './adapters/dsh/apply.mjs'
import {
  createPreStepHandler,
} from './adapters/dsh/prestep.mjs'
import { attachTreeIngest, createTreeIngest } from './adapters/dsh/tree-ingest.mjs'
import { attachSceneRecorder } from './adapters/dsh/scene.mjs'
import { extractScene, pathPatternOf, timeWindowOf, intimacyOf, createSceneTracker } from './memory/scene.mjs'
import { latestScene, whenFromScene, pathGlobOf } from './memory/scene-link.mjs'
import { getWhen } from './memory/when.mjs'
import { personalizedPageRank } from './memory/ppr.mjs'
import { nextMomentum, initialState, createMomentumStore, MOMENTUM_RESET } from './memory/momentum.mjs'
import { sameSceneEdges, sameSourceEdges, graphStats, ensureEdgeTable, upsertEdges } from './memory/graph.mjs'
import { preferInWindow, originOfSummary, originAdds, relatedByEdges, mergeSameFact } from './core/tree/recall-bridge.mjs'
import { putRecallCandidates, getRecallCandidates, clearRecallCandidates } from './core/tree/recall-candidates.mjs'
import { recordRecallEvents } from './core/tree/feedback.mjs'
import { associateByPPR } from './memory/assoc.mjs'
import { extractRecords, splitTriggers } from './core/record-extract.mjs'
import { pruneBackups } from './core/backup.mjs'
import { anchorRangeMs, describeAnchor, parseOriginAnchor } from './memory/origin-anchor.mjs'
import { createTokenizer, clearTokenizerCache } from './core/tree/terms.mjs'
import { searchSummaries, summaryFrags, expandTerms } from './core/tree/retrieve.mjs'
import { parseTimeWindow } from './core/time-window.mjs'
import { treeStats, ensureTreeSchema } from './core/tree/schema.mjs'
import { extractiveSummary } from './core/tree/summary.mjs'
import { rebuildExpand } from './core/tree/expand.mjs'
import {
  measureInjections,
  measureRequestBudget,
  planBudget,
  countSnapshots,
  detectSnapshotDrift,
  planSnapshotPrune,
  snapshotMetaOf,
  rememberUserTexts,
  recentUserQuery,
  maybeLogTier,
  countResidentEntries,
  loadPendingItems,
  loadLessonHead,
  loadMemoryHeads,
  detectPinnedAnomalies,
  countPinnedEntries,
  countSoulNodes,
  textOfMessage,
} from './core/budget.mjs'
import {
  normalizeConfig,
  RELATIONS_CAP,
  readMood,
  readRelations,
  appendRelation,
  writeMood,
  readRouterLines,
} from './core/config.mjs'
import {
  TOTAL_TOKENS,
  HARD_SOUL_TOKENS,
  SOUL_TOKEN_CEILING,
  DEFAULT_SOUL_WARN_TOKENS,
  SOUL_STATE_MAX_CHARS,
} from './core/constants.mjs'
import {
  maybeRunProbe,
  pickProbeWords,
  readProbeState,
  runProbes,
} from './core/probe.mjs'
import {
  resolveWorkspace,
} from './core/prompt.mjs'
import {
  planStateEmit,
  SOUL_STATE_KIND,
  SOUL_TRIGGER_KIND,
  SOUL_RECALL_KIND,
  SOUL_ASSOC_KIND,
  RECALL_TEXT_MAX_CHARS,
  pickRecallEntry,
  renderRecall,
  resetRecallCooldownOnReload,
} from './core/recall-state.mjs'
import {
  createRecall,
  createPersist,
  readRulesIndex,
  searchRules,
  createRecallSources,
  searchIndexSource,
  resetIndexCircuit,
  indexCircuitState,
  hitConfidence,
  tierStop,
} from './core/recall.mjs'
import {
  createMemoryBackend,
  searchMemoryByContext,
  snippetAround,
} from './core/search.mjs'
import {
  composeSoul,
  composeSoulStable,
  composeSoulState,
  renderDueLine,
  planSoulSplit,
  decideReload,
  SOUL_STAGES,
  MINIMAL_SOUL,
  parseSoul,
  readSoul,
  readSoulSources,
} from './core/soul.mjs'
import {
  estimateTokens,
} from './core/surface.mjs'
import {
  loadTriggers,
  selectTriggers,
  pickTriggerText,
  resetTriggerCooldownOnReload,
} from './core/triggers.mjs'
import {
  guardTool,
} from './core/validate.mjs'
import {
  configureIo,
  resetIo,
  ioStatus,
} from './io.mjs'

import { putMemory } from './memory/builtin.mjs'
import * as builtinMemory from './memory/builtin.mjs'
import { buildReflectPrompt, shouldInjectReflect, REFLECT_MARK } from './core/reflect.mjs'
import { remember } from './core/remember.mjs'
import { previewDecay, applyDecay } from './memory/decay.mjs'
import { health, isBrokenSearchResult, renderHealth } from './memory/health.mjs'
import { anchorOf, looksLikeAnchor, parseSettle, renderAnchored } from './memory/anchor.mjs'
import { parseDue } from './memory/time.mjs'
import { renderRouteResult, routeRecords } from './memory/route.mjs'
import { bridgeEntries } from './adapters/dsh/net-bridge.mjs'
import { readSnapshot as readPersonaSnapshot } from './core/persona.mjs'
import { ZONES, buildZoneIndex, scanZones, writeZoneIndex } from './core/zones.mjs'

import { bigramsOf, findDuplicatePairs, jaccardOf, lint, readDbEntries, readZoneEntries, soulweaveBlockOf, withTokens } from './core/soul_lint.mjs'

import { cueStats, readCueMap, runCue } from './core/cue.mjs'
import { createCapabilities } from './index.js'
import { GAMEDEV_STOP, GAMEDEV_ZH } from './core/gamedev.mjs'
import { budgetTokensOfChars, planForDb, resolveTierBudget, scoreParts } from './core/tier.mjs'
import { planToolOutputs, restoreFromExport, runToolout } from './core/toolout.mjs'

const root = mkdtempSync(join(tmpdir(), 'dsh-soul-check-'))
const results = []
let failed = 0

async function test(id, title, fn) {
  try {
    const detail = await fn()
    results.push({ id, title: title, ok: true, detail: String(detail ?? '') })
  } catch (error) {
    failed += 1
    results.push({ id, title: title, ok: false, detail: String(error?.message ?? error) })
  }
}

function write(relPath, text) {
  const target = join(root, relPath)
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, text, 'utf8')
  return target
}

// ---------------------------------------------------------------------------
// 靶子：soul.md / 笔记 / 封存段 / 记忆库
// ---------------------------------------------------------------------------

const soulOk = write(
  'soul/soul.md',
  [
    '# 示例人格',
    '',
    '## 身份',
    '- 我叫示例助手，用户叫我小助手',
    '- 说话直接，不用敬语',
    '- 简体中文',
    '',
    '## 认知',
    '- 先取证再动手',
    '',
    '## 禁令',
    '- 不物理注入鼠标键盘',
    '',
    '## 反哺',
    '- 2026-10-24 被纠正：别把未验证写成已修复',
    '',
  ].join('\n'),
)

const soulBloated = write(
  'soul/big.md',
  [
    '## 身份',
    `- ${'称呼很多字'.repeat(40)}`,
    `- ${'语气三档很多字'.repeat(40)}`,
    `- ${'界线很多字'.repeat(40)}`,
    '## 认知',
    `- ${'认知倾向很多字'.repeat(40)}`,
    '## 禁令',
    `- ${'硬界线很多字'.repeat(40)}`,
  ].join('\n'),
)

const notesDir = join(root, 'notes')
write('notes/sub/2026-10-20-manifest.md', '今天定了：封存 manifest 是 append-only，后行覆盖前行。\n第二行无关内容。\n')

const archiveRoot = join(root, 'archive')
write('archive/sessions/s1/seg-10-12.md', '# 段 10–12\n封存 manifest 与记忆库是两套东西，别混。\n普通一行。\n')
write(
  'archive/manifest.jsonl',
  `${JSON.stringify({
    seg_id: 'seg-10-12',
    session: 's1',
    file: 'sessions/s1/seg-10-12.md',
    from_seq: 10,
    to_seq: 12,
    msg_count: 3,
    topic: '封存 manifest 讨论',
    keywords: ['封存', 'manifest', '归档'],
    sha256: 'deadbeef',
    sealed_at: '2026-10-20T10:00:00+08:00',
  })}\n`,
)


// 2026-11-24 CI：封存源以前直接指向开发机安装的 dsh-sealed-segments，CI 上必然找不到。
// 这里造一个遵守同一契约的最小 stub（createManifestReader + searchArchive），
// 让 §8.4 只验「封存源接进来后能出 loc/snippet」，不验第三方包的实现。
write('sealed-stub.mjs', `
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export function createManifestReader({ manifestPath }) {
  return () => {
    try {
      return readFileSync(manifestPath, 'utf8')
        .trim()
        .split(/\\r?\\n/)
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    } catch {
      return []
    }
  }
}

export function searchArchive(records, { query, limit, options }) {
  const words = String(query ?? '').split(/\\s+/).filter(Boolean)
  const display = []
  let hits = 0
  for (const record of records) {
    let body = ''
    try {
      body = readFileSync(join(options.archiveRoot, record.file), 'utf8')
    } catch {
      continue
    }
    if (!words.every((word) => body.includes(word))) continue
    hits += 1
    display.push(\`== \${record.seg_id} · \${record.topic ?? ''} · 命中 1 处\`)
    const line = body.split(/\\r?\\n/).find((item) => words.every((word) => item.includes(word))) ?? ''
    display.push(\`> 1| \${line}\`)
    if (hits >= limit) break
  }
  return { display, hits }
}
`)

const memoryDbPath = join(root, 'memory.db')
{
  const db = new DatabaseSync(memoryDbPath)
  const tables = {
    soul: 'id text primary key, content text, status text',
    rules: 'id text primary key, content text, status text',
    user: 'id text primary key, content text, status text',
    project: 'id text primary key, content text, status text, project text, subcategory text',
    fact: 'id text primary key, content text, status text, title text, keywords text, project text',
    topic: 'id text primary key, content text, status text, title text, keywords text, goal text',
    lesson: 'id text primary key, content text, status text, title text, keywords text, corrected integer',
  }
  for (const [table, cols] of Object.entries(tables)) db.exec(`create table ${table} (${cols})`)
  db.prepare('insert into lesson (id, content, status, title, keywords, corrected) values (?,?,?,?,?,?)').run(
    'm00042',
    '封存 manifest 后行覆盖前行，别按行数判断段数。',
    'active',
    '封存段 manifest 语义',
    '封存 manifest 覆盖',
    1,
  )
  db.prepare('insert into project (id, content, status, project, subcategory) values (?,?,?,?,?)').run(
    'p00001',
    '把 dsh-soul 的 MVP 跑通',
    'active',
    'dsh',
    'todo',
  )
  db.prepare('insert into fact (id, content, status, title, keywords, project) values (?,?,?,?,?,?)').run(
    'f00001',
    '封存段原文在 archive 目录下',
    'active',
    '封存位置',
    '封存 路径',
    'dsh',
  )
  db.prepare('insert into fact (id, content, status, title, keywords, project) values (?,?,?,?,?,?)').run(
    'f00002',
    '这条没有标题也没有关键词，用来测 cue 留空',
    'active',
    '',
    '',
    '',
  )
  db.close()
}

const config = normalizeConfig({
  soulPath: soulOk,
  notesDir,
  archiveRoot,
  memoryDbPath,
  logPath: join(root, 'logs/soul.log'),
  // 2026-12-01：测试别往生产 stateDir 里写 recall-miss（第一次跑污染了 3 行假记录）。
  stateDir: join(root, 'state-base'),
  soulMaxTokens: 200,
  // 2026-11-03 开源化：sealed 源默认不注册（§C），测试要显式打开它才能验封存检索。
  sealedSegmentsModule: join(root, 'sealed-stub.mjs'),
})

const words = ['封存', 'manifest']

// ---------------------------------------------------------------------------
// §8.1 魂引 token ≤ 400（用超量假数据触发截断）
// ---------------------------------------------------------------------------

await test('§8.1', '魂引硬上限：超量 soul.md 截断后 ≤400 且 ≤200 起步值', () => {
  const soul = parseSoul(readFileSync(soulBloated, 'utf8'))
  const big = composeSoul({ soul, at: new Date('2026-10-24T22:00:00+08:00'), workspace: FIXTURE_WS, maxTokens: HARD_SOUL_TOKENS })
  assert.ok(big.tokens <= HARD_SOUL_TOKENS, `400 上限被突破：${big.tokens}`)
  const small = composeSoul({ soul, at: new Date('2026-10-24T22:00:00+08:00'), workspace: FIXTURE_WS, maxTokens: 200 })
  assert.ok(small.tokens <= 200, `200 起步值被突破：${small.tokens}`)
  assert.ok(small.text.includes('身份'), '超量时「身份」整条丢了')
  return `400→${big.tokens}tok(${big.stage}) / 200→${small.tokens}tok(${small.stage})`
})

// ---------------------------------------------------------------------------
// §8.2 / §8.3 四类注入合计 ≤700，且让步顺序是 封存目录 → 分区目录
// ---------------------------------------------------------------------------

function fakeMessages() {
  const filler = (label, tokens) => `[${label}]${'占位内容'.repeat(Math.ceil((tokens * 1) / 4))}`
  return [
    {
      id: 'time-1',
      role: 'user',
      content: [{ type: 'text', text: filler('时间行', 60) }],
      source: { kind: 'realtime-clock' },
    },
    {
      id: 'partition-1',
      role: 'user',
      content: [{ type: 'text', text: filler('分区目录', 1200) }],
      source: { kind: 'context-index' },
    },
    {
      id: 'archive-1',
      role: 'user',
      content: [{ type: 'text', text: filler('封存目录', 400) }],
      source: { kind: 'archive-seal-hint' },
    },
  ]
}

const fakeDecision = { messages: fakeMessages() }

function fakePayload(turn) {
  return {
    turn,
    step: 1,
    agent: { session: { id: 'check-session', cwd: FIXTURE_WS } },
    messages: [],
    signal: undefined,
  }
}

async function runHandler(handler, turn) {
  return handler(fakePayload(turn), async () => fakeDecision)
}

await test('§8.2', '全部注入 ≤700，且魂引核心（身份 / 禁令）未被砍', async () => {
  const handler = createPreStepHandler({ config, now: () => new Date('2026-10-24T22:05:00+08:00'), pendingLoader: () => [] })
  const decision = await runHandler(handler, 1)
  const measured = measureInjections(decision.messages)
  // 2026-10-24 决策：enforceBudget 默认 false（不许静默裁掉别人的注入）。≤700 只在打开时成立。
  const enforcing = await runHandler(
    createPreStepHandler({
      config: { ...config, enforceBudget: true },
      now: () => new Date('2026-10-24T22:05:00+08:00'),
      pendingLoader: () => [],
    }),
    1,
  )
  const enforcedTotal = measureInjections(enforcing.messages).total
  assert.ok(enforcedTotal <= TOTAL_TOKENS, `enforceBudget=true 时合计 ${enforcedTotal} > ${TOTAL_TOKENS}`)
  assert.ok(measured.total > TOTAL_TOKENS, `默认 off 时不应裁剪别人（本用例期望超预算，实际 ${measured.total}）`)
  const offSoul = decision.messages
    .filter((m) => m?.source?.kind === 'soul')
    .map((m) => m.content.map((p) => p.text).join(''))
    .join('\n')
  // 2026-10-28 改口径：四类合计那条红字（3881/800）已废——默认 off 时魂引里不该再出现它。
  // 这条守的是**新契约**：别人的账不进魂引，只报自己的常驻快照；核心两节仍不许被砍。
  assert.ok(!/【预算】\d+\/700/.test(offSoul), `四类合计的老红字又回来了：${offSoul.slice(-80)}`)
  assert.ok(!offSoul.includes('固定注入'), `作废的「固定注入 N/800」又回来了：${offSoul.slice(-80)}`)
  assert.ok(offSoul.includes('身份') && offSoul.includes('禁令'), '魂引核心两节不许被砍')
  const soulText = decision.messages
    .filter((m) => m?.source?.kind === 'soul')
    .map((m) => m.content.map((part) => part.text).join(''))
    .join('')
  assert.ok(soulText.includes('身份'), '魂引里没有「身份」')
  assert.ok(soulText.includes('禁令'), '魂引里没有「禁令」')
  return `after=${measured.total}tok per=${JSON.stringify(measured.perClass)}`
})

await test('§8.3', '降级顺序：封存目录 → 分区目录，魂引与时间行永不进砍名单', () => {
  const messageList = [...fakeMessages(), { id: 'soul-1', role: 'user', content: [{ type: 'text', text: '【魂引】' }], source: { kind: 'soul' } }]
  const plan = planBudget(measureInjections(messageList), TOTAL_TOKENS)
  assert.deepEqual(plan.cut, ['archive', 'partition'], `砍名单不对：${JSON.stringify(plan.cut)}`)
  assert.ok(!plan.cut.includes('soul') && !plan.cut.includes('time'), '魂引/时间行进砍名单')
  assert.ok(plan.after <= TOTAL_TOKENS, `让步后仍超：${plan.after}`)
  return `cut=${plan.cut.join('→')} ${plan.before}→${plan.after}tok`
})

// ---------------------------------------------------------------------------
// §8.4 三源都能命中，且带定位
// ---------------------------------------------------------------------------

/* 2026-12-02 分层召回改写了这条契约：
   主体层高置信命中时不再深查散文兜底层（这是纳定的早停规则），
   兜底层要另用「主体层答不上来」的查询单独验。 */
await test('§8.4', 'soul_recall 高置信早停：记忆库命中就不深查', async () => {
  const recall = createRecall(config)
  const result = await recall({ query: '封存 manifest', limit: 3 })
  assert.equal(result.ok, true, 'recall 失败')
  assert.ok(result.sources.memory >= 1, '记忆库没命中')
  assert.match(result.text, /记忆库\/lesson#m00042/, '记忆定位不对')
  assert.equal(result.sources.archive, 0, `高置信后不该再查封存段：${result.text}`)
  assert.match(result.text, /封存段（0 条） · 分层早停/, '封存段应标「分层早停」')
  assert.match(result.text, /笔记（0 条） · 分层早停/, '笔记应标「分层早停」')
  assert.ok(result.text.length <= 1200, `输出 ${result.text.length} 字 > 1200`)
  return `memory=${result.sources.memory} archive=${result.sources.archive} notes=${result.sources.notes}`
})

await test('§8.4b', 'soul_recall 主体层弱时兜底层照跑：封存段 + 笔记带定位', async () => {
  const recall = createRecall(config)
  /* 两个查询各自只在一个兜底源里有词——既不进记忆库，也不会互相冒充。 */
  const noteHit = await recall({ query: '无关', limit: 3 })
  assert.equal(noteHit.sources.memory, 0, `记忆库不该命中：${noteHit.text}`)
  assert.ok(noteHit.sources.notes >= 1, `笔记没命中：${noteHit.text}`)
  assert.match(noteHit.text, /2026-10-20-manifest\.md:\d+/, '笔记定位不对')
  const archiveHit = await recall({ query: '普通', limit: 3 })
  assert.equal(archiveHit.sources.memory, 0, `记忆库不该命中：${archiveHit.text}`)
  assert.ok(archiveHit.sources.archive >= 1, `封存段没命中：${archiveHit.text}`)
  assert.match(archiveHit.text, /封存段\/seg-10-12/, '封存定位不对')
  return `notes=${noteHit.sources.notes} archive=${archiveHit.sources.archive}`
})

// ---------------------------------------------------------------------------
/* 2026-12-02 状态层：未结只读 todo 表。
   反例先放一条正文里带「未结」的普通记忆——它绝不能出现在待办里。 */
await test('§8.4c', '未结/待办只从 todo 表来，不由记忆正文推断', async () => {
  const recall = createRecall(config)
  const noise = remember(config, { content: '§8.4c 记忆里写着未结，但这不是待办', project: 'r8c' })
  assert.equal(noise.ok, true, '反例记忆没写进去')
  const before = await recall({ query: '未结', limit: 5 })
  assert.ok(before.text.includes('只读 todo 表'), `未结查询没走 todo 表：${before.text}`)
  assert.ok(!before.text.includes('记忆里写着未结'), `记忆正文被当成了待办：${before.text}`)

  const todo = remember(config, { content: '§8.4c 待办：给纳讲矩阵', project: 'r8c', todo: true, due: '2026-12-05' })
  const after = await recall({ query: '未结', limit: 5 })
  assert.ok(after.text.includes(todo.todo.id), `真 todo 没出现：${after.text}`)
  assert.ok(after.text.includes('2026-12-05'), '截止没带出来')
  assert.equal(after.sources.todo, 1, `todo 计数不对：${after.sources.todo}`)
  builtinMemory.setTodoStatus(config.memoryDbPath, todo.todo.id, 'done')
  return `noise 未混入 / todo ${todo.todo.id}`
})

// §8.4d 备份轮转：同目录只留最近 3 份
// ---------------------------------------------------------------------------

await test('§8.4d', '备份只留最近 3 份，非 db 文件不动', () => {
  const dir = join(root, 'backup-rotate')
  mkdirSync(dir, { recursive: true })
  const names = ['memory-01.db', 'memory-02.db', 'memory-03.db', 'memory-04.db', 'memory-05.db', 'keep.txt']
  names.forEach((name, index) => {
    const file = join(dir, name)
    writeFileSync(file, 'x')
    const t = new Date(Date.now() - (names.length - index) * 60000)
    utimesSync(file, t, t)
  })
  const removed = pruneBackups(dir, { keep: 3 })
  assert.equal(removed.length, 2, `应删 2 份，实删 ${removed.length}`)
  assert.deepEqual(readdirSync(dir).sort(), ['keep.txt', 'memory-03.db', 'memory-04.db', 'memory-05.db'])
  return `删 ${removed.length}，留 3`
})

// §8.11 每轮一行日志，行数 = 轮次
// ---------------------------------------------------------------------------

await test('§8.11', 'soul.log 每轮一行，行数与轮次一致', async () => {
  const logPath = join(root, 'logs/turn.log')
  rmSync(logPath, { force: true })
  const handler = createPreStepHandler({
    config: normalizeConfig({ ...config, logPath }),
    now: () => new Date('2026-10-24T22:06:00+08:00'),
    pendingLoader: () => [],
  })
  for (let turn = 1; turn <= 3; turn += 1) await runHandler(handler, turn)
  const lines = readFileSync(logPath, 'utf8').trim().split(/\r?\n/)
  // 2026-12-02：势能接线后每轮多一行 momentum，注入行本身仍是每轮一行。
  const injects = lines.filter((line) => line.includes(' inject '))
  const momentums = lines.filter((line) => line.includes(' momentum '))
  assert.equal(injects.length, 3, `注入日志 ${injects.length} 行 ≠ 3 轮`)
  for (const line of injects) assert.match(line, / inject session=check-session turn=\d+ step=1 /)
  assert.equal(momentums.length, 3, `势能日志 ${momentums.length} 行 ≠ 3 轮`)
  for (const line of momentums) assert.match(line, / momentum value=0\.\d\d->0\.\d\d ms=\d+ tools=\d+ intimacy=0\.\d\d/)
  return `3 轮 → 注入 ${injects.length} 行 + 势能 ${momentums.length} 行`
})

// ---------------------------------------------------------------------------
// 本地加固
// ---------------------------------------------------------------------------

await test('L1', 'soul.md 缺失：不崩，仍注入「现在在哪 / 记忆（含工具入口）」', async () => {
  const missing = normalizeConfig({ ...config, soulPath: join(root, 'soul/missing.md'), logPath: join(root, 'logs/missing.log') })
  const handler = createPreStepHandler({ config: missing, now: () => new Date('2026-10-24T22:07:00+08:00'), pendingLoader: () => [] })
  const decision = await runHandler(handler, 1)
  const soulText = decision.messages.filter((m) => m?.source?.kind === 'soul').map((m) => m.content[0].text).join('')
  assert.ok(soulText.includes('现在在哪'), '缺文件时没有「现在在哪」')
  assert.ok(soulText.includes('【记忆】'), '缺文件时没有「【记忆】」')
  assert.ok(soulText.includes('soul_recall'), '缺文件时没有工具入口行')
  return `${estimateTokens(soulText)}tok`
})

await test('L2', '极端小预算仍保留「身份」（只裁内容，不整条删）', () => {
  const soul = parseSoul(readFileSync(soulBloated, 'utf8'))
  const out = composeSoul({ soul, at: new Date(), workspace: FIXTURE_WS, maxTokens: 40 })
  assert.ok(out.tokens <= 40, `${out.tokens} > 40`)
  assert.ok(out.text.includes('身份'), '小预算下「身份」丢了')
  return `${out.tokens}tok stage=${out.stage}`
})

await test('L3', '现在在哪：记忆库 todo 进魂引，且只取上限条数', () => {
  const handler = createPreStepHandler({ config, now: () => new Date('2026-10-24T22:08:00+08:00') })
  assert.equal(typeof handler, 'function', '工厂没返回函数')
  const soul = parseSoul(readFileSync(soulOk, 'utf8'))
  const out = composeSoul({
    soul,
    at: new Date('2026-10-24T22:08:00+08:00'),
    workspace: FIXTURE_WS,
    pending: ['把 dsh-soul 的 MVP 跑通', '第二条', '第三条', '第四条'],
    maxTokens: 200,
    pendingMode: 'full',
  })
  assert.ok(out.text.includes('未结：'), '魂引里没有「未结」')
  assert.ok(!out.text.includes('第四条'), '未结超过 3 条没截断')
  // 2026-11-01：默认改成 count 模式——未结只报条数，正文按需 soul_recall。
  const compact = composeSoul({
    soul,
    at: new Date('2026-10-24T22:08:00+08:00'),
    workspace: FIXTURE_WS,
    pending: ['把 dsh-soul 的 MVP 跑通', '第二条', '第三条', '第四条'],
    maxTokens: 200,
    pendingMode: 'count',
  })
  assert.ok(/未结 4 条 → soul_recall\('未结'\)/.test(compact.text), 'count 模式没只报条数')
  return out.stage
})


await test('L4', '工作区取会话头 cwd（不落到宿主 profile 目录）', () => {
  const header = resolveWorkspace({ agent: { session: { id: 's', header: { cwd: FIXTURE_WS } } } })
  assert.equal(header, FIXTURE_WS, `header.cwd 没被采纳：${header}`)
  const legacy = resolveWorkspace({ agent: { session: { id: 's', cwd: 'D:\\project' } } })
  assert.equal(legacy, 'D:\\project', `session.cwd 兜底失效：${legacy}`)
  const override = resolveWorkspace({ agent: { session: { header: { cwd: FIXTURE_WS } } } }, { workspace: 'F:\\x' })
  assert.equal(override, 'F:\\x', '显式 workspace 没优先')
  const posix = resolveWorkspace({ agent: { session: { id: 's', header: { cwd: '/home/guyu/project/dsh-soulweave' } } } })
  assert.equal(posix, '/home/guyu/project/dsh-soulweave', `POSIX 绝对路径没被采纳：${posix}`)
  return `${header} / ${legacy} / ${override}`
})
// ---------------------------------------------------------------------------
// 二期模块 A：cue 化（§6.2 干跑不动库 / §6.3 真跑有数据且 recall 仍命中）
// ---------------------------------------------------------------------------

function sha256File(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

await test('A1', 'soul_cue preview：库字节不变、不建 cue 表、报「有 N / 留空 M」与示例', () => {
  const before = sha256File(memoryDbPath)
  const result = runCue(memoryDbPath, join(root, 'state-a'), { mode: 'preview', limit: 10 })
  assert.equal(result.ok, true, `preview 失败：${result.text}`)
  assert.equal(sha256File(memoryDbPath), before, 'preview 改动了库字节')
  const db = new DatabaseSync(memoryDbPath, { readOnly: true })
  const created = db.prepare("select name from sqlite_master where type='table' and name='cue'").all().length
  db.close()
  assert.equal(created, 0, 'preview 建了 cue 表')
  assert.ok(result.stats.total >= 3, `总条数不对：${result.stats?.total}`)
  assert.ok(result.stats.empty >= 1, '没有识别出凑不满 3 词的条目')
  assert.match(result.text, /有 \d+ 条、留空 \d+ 条/, '输出里没有「有 N 条 / 留空 M 条」')
  assert.match(result.text, /· fact#f0000\d → /, '没有示例行')
  return `total=${result.stats.total} withCue=${result.stats.withCue} empty=${result.stats.empty} sha256 未变`
})

await test('A2', 'soul_cue append：先备份再写、cue 表有数据、未空条目仍报留空', () => {
  const result = runCue(memoryDbPath, join(root, 'state-b'), { mode: 'append', limit: 10 })
  assert.equal(result.ok, true, `append 失败：${result.text}`)
  assert.ok(result.backup, '没有备份路径')
  assert.ok(existsSync(result.backup), `备份文件不存在：${result.backup}`)
  assert.ok(readFileSync(result.backup).length > 0, '备份是空文件')
  const stats = cueStats(memoryDbPath)
  assert.ok(stats.total >= 2, `cue 表行数太少：${stats.total}`)
  const db = new DatabaseSync(memoryDbPath, { readOnly: true })
  const map = readCueMap(db)
  db.close()
  assert.ok(map && map.size >= 2, 'readCueMap 读不到新写的 cue')
  return `backup=${result.backup.split(/[\\/]/).pop()} rows=${stats.total}`
})

await test('A3', 'cue 生效后 soul_recall 走 cue 路径仍能命中，且命中带正文摘要', async () => {
  const recall = createRecall(config)
  const result = await recall({ query: '封存 manifest', limit: 3 })
  assert.equal(result.ok, true, 'recall 失败')
  assert.ok(result.sources.memory >= 1, `cue 路径没命中记忆：${result.text}`)
  assert.match(result.text, /记忆库\/lesson#m00042/, '定位不对')
  assert.ok(result.text.includes('后行覆盖前行'), '摘要里没有正文片段')
  return `memory=${result.sources.memory} chars=${result.text.length}`
})

// ---------------------------------------------------------------------------
// 二期模块 B：工具输出归档（§6.4 干跑 / §6.5 真跑 / §6.6 回滚演练）
// ---------------------------------------------------------------------------

const tooloutDb = join(root, 'bili/index.db')
{
  mkdirSync(dirname(tooloutDb), { recursive: true })
  const db = new DatabaseSync(tooloutDb)
  db.exec('create table content (hash text primary key, byte_len integer not null, refcount integer not null default 0, algo text not null default \'sha256\', bytes blob not null)')
  db.exec('create table messages (session_id text not null, seq integer not null, msg_id text not null, ref text, ref_num integer, role text not null, kind text not null default \'message\', content_hash text not null, primary key (session_id, seq))')
  db.exec('create table blocks (block_id text primary key, session_id text, ord integer, start_seq integer, end_seq integer, tier integer, payload_json text)')
  const put = (seq, role, kind, msgId, text) => {
    const buf = Buffer.from(text, 'utf8')
    const hash = createHash('sha256').update(buf).digest('hex')
    db.prepare('insert or ignore into content (hash, byte_len, refcount, bytes) values (?,?,?,?)').run(hash, buf.length, 1, buf)
    db.prepare('insert into messages (session_id, seq, msg_id, ref, role, kind, content_hash) values (?,?,?,?,?,?,?)').run(
      's-toolout', seq, msgId, `m0000${seq}`, role, kind, hash,
    )
    return hash
  }
  for (const seq of [1, 4, 6, 8, 10, 12]) put(seq, 'user', 'text', `u${seq}`, `第 ${seq} 轮的用户消息，用来当 turn 分界`)
  put(2, 'tool', 'tool-result', 't2', '短输出，不该被动')
  const bigA = `工具输出 A：${'文件内容行'.repeat(200)}`
  const bigB = `工具输出 B：${'构建日志行'.repeat(200)}`
  put(3, 'tool', 'tool-result', 't3', bigA)
  put(5, 'tool', 'tool-result', 't5', bigB)
  put(11, 'tool', 'tool-result', 't11', `最近一轮的工具输出：${'近的'.repeat(300)}`)
  db.close()
}

await test('B1', 'soul_toolout preview：只报数、库字节不变、近 N 轮与短文不动', () => {
  const before = sha256File(tooloutDb)
  const result = runToolout(tooloutDb, join(root, 'archive'), { mode: 'preview', sessionId: 's-toolout', recentTurns: 3, minChars: 400 })
  assert.equal(result.ok, true, `preview 失败：${result.text}`)
  assert.equal(sha256File(tooloutDb), before, 'preview 改动了库字节')
  assert.equal(result.stats.segments, 2, `应挑出 2 段，实际 ${result.stats.segments}`)
  assert.match(result.text, /将归档 2 段 \/ 共 \d+ 字符 \/ 预计省 \d+ tok/, '输出措辞不对')
  assert.ok(!result.text.includes('seq=2'), '短文不该进清单')
  assert.ok(!result.text.includes('seq=11'), '最近一轮不该进清单')
  return `${result.text.split('\n')[0].replace(/^【[^】]+】/, '')}`
})

await test('B2', 'soul_toolout apply：先备份、导出原文、换成一指针、没有 DELETE', () => {
  const before = sha256File(tooloutDb)
  const result = runToolout(tooloutDb, join(root, 'archive'), { mode: 'apply', confirm: true, sessionId: 's-toolout', recentTurns: 3, minChars: 400 })
  assert.equal(result.ok, true, `apply 失败：${result.text}`)
  assert.ok(result.backup && existsSync(result.backup), '没有整库备份')
  const exported = readdirSync(join(root, 'archive', 'toolout'))
  assert.equal(exported.length, 2, `导出文件数不对：${exported.length}`)
  const db = new DatabaseSync(tooloutDb, { readOnly: true })
  const rows = db.prepare("select seq, c.bytes as bytes from messages m join content c on c.hash = m.content_hash where m.session_id = 's-toolout' and seq in (3,5)").all()
  const total = db.prepare("select count(*) as n from messages where session_id = 's-toolout'").get().n
  const contents = db.prepare('select count(*) as n from content').get().n
  db.close()
  assert.equal(total, 10, `消息行数变了（不许 DELETE）：${total}`)
  assert.ok(contents >= 9, '指针 content 行没插入')
  for (const row of rows) {
    const text = Buffer.from(row.bytes).toString('utf8')
    assert.ok(text.startsWith('[工具输出已归档]'), `seq=${row.seq} 没换成指针：${text.slice(0, 40)}`)
  }
  assert.ok(sha256File(tooloutDb) !== before, 'apply 后库字节没变化')
  return `${result.stats.tokens}tok / backup=${result.backup.split(/[\\/]/).pop()} / files=${exported.length}`
})

await test('B3', 'soul_toolout restore：按导出文件把原文塞回去（回滚演练）', () => {
  const dir = join(root, 'archive', 'toolout')
  const file = readdirSync(dir).find((name) => name.includes('-3.md'))
  assert.ok(file, '找不到 seq=3 的导出文件')
  const restored = restoreFromExport(tooloutDb, join(dir, file))
  assert.equal(restored.ok, true, `restore 失败：${restored.error}`)
  const db = new DatabaseSync(tooloutDb, { readOnly: true })
  const row = db.prepare("select c.bytes as bytes from messages m join content c on c.hash = m.content_hash where m.session_id = 's-toolout' and seq = 3").get()
  db.close()
  const text = Buffer.from(row.bytes).toString('utf8')
  assert.ok(text.startsWith('工具输出 A：'), `原文没塞回去：${text.slice(0, 30)}`)
  assert.ok(text.includes('文件内容行'.repeat(3)), '原文内容不完整')
  return `seq=3 恢复 ${restored.chars} 字符`
})

// ---------------------------------------------------------------------------
// 报告
// ---------------------------------------------------------------------------

await test('§7.1', 'soul_persist：只追加第四节、先预览、落盘留备份、按 id 去重', async () => {
  const dbPath = join(root, 'soul-persist.db')
  const db = new DatabaseSync(dbPath)
  db.exec(
    'create table lesson(id text, title text, content text, importance integer, keywords text, status text, source_session text, hit_count integer, created_at integer, updated_at integer, last_accessed_at integer, corrected integer, project text)',
  )
  db.prepare('insert into lesson values(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(
    'abcdef12-0000-0000-0000-000000000000', '关于：测试教训', '', 1, '', 'active', '', 0,
    Date.now(), Date.now(), 0, 1, '全局',
  )
  db.close()

  const soulPath = join(root, 'soul-persist.md')
  const head = '# T\n\n## 身份\n- a\n\n## 反哺\n'
  writeFileSync(soulPath, head, 'utf8')
  const persist = createPersist({ soulPath, memoryDbPath: dbPath })

  const pre = await persist({})
  assert.equal(pre.pending, 1, '预览应看到 1 条待追加')
  assert.equal(readFileSync(soulPath, 'utf8'), head, '预览不许写盘')

  const app = await persist({ mode: 'append', limit: 5 })
  const after = readFileSync(soulPath, 'utf8')
  assert.equal(app.added, 1, '应追加 1 条')
  assert.ok(after.startsWith(head), '前三节不许被改写')
  assert.ok(after.includes('abcdef12'), '缺来源 id')
  assert.ok(readdirSync(root).some((f) => f.includes('bak-persist')), '落盘前必须备份')

  const again = await persist({})
  assert.equal(again.pending, 0, '追加后应去重到 0')
  return '预览不写盘 / 追加 1 条 / 前三节未动 / 已备份 / 去重到位'
})

// ---------------------------------------------------------------------------
await test('B4', 'soul_toolout apply 不带 confirm 时拒绝写库', () => {
  const result = runToolout(tooloutDb, join(root, 'archive'), { mode: 'apply', sessionId: 's-toolout', recentTurns: 3, minChars: 400 })
  assert.equal(result.ok, false, '没 confirm 也写了')
  assert.match(result.text, /【拒绝】/, '拒绝文案不对')
  return 'rejected without confirm'
})

// 模块 C：能力清单与建议（靶子 = 假插件目录 + 假代理库）
// ---------------------------------------------------------------------------

const capPlugins = join(root, 'plugins')
for (const [plugin, prefix] of [['dsh-alpha', 'alpha'], ['dsh-beta', 'beta'], ['dsh-gamma', 'gamma']]) {
  const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((letter) => `${prefix}_${letter}`)
  write(`plugins/${plugin}/index.js`, names.map((tool) => `  ctx.tools.register({ name: '${tool}' })\n`).join(''))
}
const capBili = join(root, 'capbili', 'index.db')
{
  mkdirSync(dirname(capBili), { recursive: true })
  const db = new DatabaseSync(capBili)
  db.exec('create table sessions (session_id text primary key, created_at integer)')
  db.exec('create table content (hash text primary key, byte_len integer, refcount integer, algo text, bytes blob)')
  db.exec('create table messages (session_id text, seq integer, msg_id text, ref text, role text, kind text, content_hash text)')
  db.prepare('insert into sessions (session_id, created_at) values (?, ?)').run('s1', Math.floor(Date.now() / 1000))
  let seq = 0
  for (const [tool, times] of [['alpha_a', 25], ['alpha_b', 12], ['alpha_c', 3], ['alpha_d', 1]]) {
    for (let index = 0; index < times; index += 1) {
      seq += 1
      const hash = `h${seq}`
      const text = JSON.stringify({ role: 'assistant', contentType: 'tool-call', toolName: tool })
      db.prepare('insert into content (hash, byte_len, refcount, algo, bytes) values (?,?,?,?,?)').run(hash, Buffer.byteLength(text), 1, 'none', Buffer.from(text, 'utf8'))
      db.prepare('insert into messages (session_id, seq, msg_id, ref, role, kind, content_hash) values (?,?,?,?,?,?,?)').run('s1', seq, `m${seq}`, `r${seq}`, 'assistant', 'text', hash)
    }
  }
  db.close()
}

const capConfig = normalizeConfig({
  ...config,
  capabilitiesPath: join(root, 'notes/capabilities.md'),
  biliDbPath: capBili,
  pluginRoots: [capPlugins],
  stateDir: join(root, 'state'),
  logPath: join(root, 'logs/cap.log'),
})
const capabilities = createCapabilities({ config: capConfig })

await test('C1', 'soul_capabilities 清单：≥20 行、每行带调用次数与建议、write 才落盘', () => {
  const result = capabilities({ write: true })
  assert.equal(result.ok, true, '清单失败')
  assert.ok(result.rows >= 20, `只有 ${result.rows} 个工具`)
  assert.ok(existsSync(capConfig.capabilitiesPath), '清单文件没写出来')
  const text = readFileSync(capConfig.capabilitiesPath, 'utf8')
  const rows = text.split(/\r?\n/).filter((line) => /^\| .+ \| .+ \| \d+ \|/.test(line))
  assert.ok(rows.length >= 20, `表里只有 ${rows.length} 行`)
  assert.match(text, /\| alpha_a \| dsh-alpha \| 25 \| 常驻 \|/, '调用最多的工具行不对')
  assert.match(text, /\| alpha_d \| dsh-alpha \| 1 \| 按需 \|/, '1 次的工具行不对')
  assert.match(text, /\| beta_a \| dsh-beta \| 0 \| 按需（候选） \|/, '0 次的工具行不对')
  return `${result.rows} 个工具 / ${rows.length} 行表`
})

await test('C2', 'soul_capabilities 建议：按查询词给 3–5 个候选工具名', () => {
  const memory = capabilities({ query: '记忆检索' })
  assert.equal(memory.ok, true, '建议失败')
  assert.match(memory.text, /soul_recall/, '记忆类查询没给 soul_recall')
  const found = /候选 (\d+) 个/.exec(memory.text)
  const names = Number(found?.[1] ?? 0)
  assert.ok(names >= 3 && names <= 5, `候选数 ${names} 不在 3–5`)
  const edit = capabilities({ query: '改文件写代码' })
  assert.match(edit.text, /edit/, '改文件类查询没给编辑类工具')
  return `记忆→${names} 个候选；改文件→命中`
})

// ---------------------------------------------------------------------------
// D：工具 execute 的返回契约（宿主按 output.schema 校验；undefined / 多出来的键都会炸）
// 2026-10-25 真实事故：preview 时把 undefined 塞进 backup（schema 声明 string）
// → 宿主报 `invalid output / must be a string`，而按旧自测全绿，因为只测了 runCue()。
// ---------------------------------------------------------------------------

function assertLossless(value, name, path = name) {
  if (value === undefined) throw new Error(`${path} 出现 undefined（不是无损 JSON）`)
  if (typeof value === 'function') throw new Error(`${path} 是函数（不是无损 JSON）`)
  if (typeof value === 'number' && !Number.isFinite(value)) throw new Error(`${path} 是 ${value}`)
  if (Array.isArray(value)) return value.forEach((item, index) => assertLossless(item, name, `${path}[${index}]`))
  if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) assertLossless(item, name, `${path}.${key}`)
  }
}

function assertSchemaValue(schema, value, path) {
  if (value === undefined) throw new Error(`${path} 缺值（undefined）`)
  if (value === null) throw new Error(`${path} 是 null（schema 没声明可空）`)
  const types = Array.isArray(schema.type) ? schema.type : schema.type ? [schema.type] : []
  const matches = (type) => {
    if (type === 'object') return typeof value === 'object' && !Array.isArray(value)
    if (type === 'array') return Array.isArray(value)
    if (type === 'integer') return Number.isInteger(value)
    if (type === 'number') return typeof value === 'number' && Number.isFinite(value)
    if (type === 'string') return typeof value === 'string'
    if (type === 'boolean') return typeof value === 'boolean'
    return true
  }
  if (types.length > 0 && !types.some(matches)) {
    throw new Error(`${path} 类型是 ${Array.isArray(value) ? 'array' : typeof value}，schema 要 ${types.join('|')}`)
  }
  if (types.includes('object') && value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      const sub = schema.properties?.[key]
      if (!sub) {
        if (schema.additionalProperties === false) throw new Error(`${path}.${key} 不在 schema 里（additionalProperties:false）`)
        continue
      }
      assertSchemaValue(sub, item, `${path}.${key}`)
    }
    for (const key of schema.required ?? []) {
      if (value[key] === undefined) throw new Error(`${path}.${key} 缺失（required）`)
    }
  }
}

await test('D1', '十五个工具的 execute：无损 JSON + 合 output.schema（不许 undefined/null 塞非 nullable 键）', async () => {
  const toolConfig = normalizeConfig({
    ...config,
    biliDbPath: tooloutDb,
    capabilitiesPath: join(root, 'notes/caps-d1.md'),
    pluginRoots: [capPlugins],
    stateDir: join(root, 'state-d1'),
    logPath: join(root, 'logs/d1.log'),
  })
  const tools = createTools(toolConfig)
  assert.equal(tools.length, 16, `工具数 ${tools.length} ≠ 16`)
  const calls = {
    soul_recall: { query: '封存 manifest', limit: 1 },
    soul_open: {},
    soul_persist: { mode: 'preview', limit: 1 },
    soul_toolout: { mode: 'preview', sessionId: 's-toolout', recentTurns: 3, minChars: 400, limit: 1 },
    soul_cue: { mode: 'preview', limit: 1 },
    soul_capabilities: { query: '记忆检索', limit: 3 },
    soul_tier: { mode: 'preview', budgetTokens: 600, limit: 3 },
    // 没接 sessions 服务时也要给得出话（不能抛）
    soul_surface: { mode: 'preview' },
    soul_relations: { limit: 2 },
    soul_mood: {},
    soul_remember: { content: 'D1 冒烟写入：工具面检查', project: 'd1' },
    soul_project: { project: 'd1' },
    soul_todo: { action: 'list', limit: 2 },
    soul_audit: { writeNote: false },
    soul_archive: { mode: 'dry-run', ids: [] },
    soul_day: { date: '2026-11-28' },
  }
  const details = []
  for (const tool of tools) {
    const args = calls[tool.name]
    assert.ok(args, `没给 ${tool.name} 准备调用参数`)
    const value = await tool.execute(args)
    assertLossless(value, tool.name)
    assertSchemaValue(tool.output.schema, value, tool.name)
    const rendered = tool.output.render(args, value)
    assert.ok(rendered?.[0]?.text?.length > 0, `${tool.name} 的 render 没输出文本`)
    details.push(`${tool.name}✓`)
  }
  // 反证：把当初那个 bug 原样塞回去，断言必须抓到（否则这条测试是空的）
  assert.throws(() => assertLossless({ ok: true, text: 'x', backup: undefined }, 'fake'), /undefined/)
  return details.join(' ')
})

// ---------------------------------------------------------------------------
// 三期 C：能力建议「不瞎凑」+ 自动取词（最近 2 条 user 消息）
// ---------------------------------------------------------------------------

await test('D2', '场景卡锚点：vault/self/<日期>.md §HH:MM → frag 时段（纯函数，时区可算）', () => {
  const a = parseOriginAnchor('原文：`vault/self/2026-11-11.md` §19:36')
  assert.equal(a?.date, '2026-11-11')
  assert.equal(a?.hh, 19)
  assert.equal(a?.mm, 36)
  const r = anchorRangeMs(a, { tzOffsetMinutes: 480 })
  assert.equal(new Date(r.from).toISOString(), '2026-11-11T11:33:00.000Z')
  assert.equal(new Date(r.to).toISOString(), '2026-11-11T11:42:00.000Z')
  assert.equal(describeAnchor(a), '2026-11-11 19:36')
  assert.equal(parseOriginAnchor('没有锚点'), null)
  const day = parseOriginAnchor('vault/self/2026-11-11.md')
  const rd = anchorRangeMs(day, { tzOffsetMinutes: 480 })
  assert.equal(rd.timed, false)
  assert.equal(new Date(rd.from).toISOString(), '2026-11-10T16:00:00.000Z')
})

await test('C3', 'soul_capabilities 自动取词：不传 query 时用最近 2 条 user 消息，无命中说「无相关能力」', () => {
  rememberUserTexts(['这张截图你帮我看下', '顺便把之前的会话翻出来'])
  const auto = capabilities({})
  assert.match(auto.text, /自动取自最近 2 条 user 消息/, '没走自动取词')
  assert.match(auto.text, /read_image/, '截图类没给 read_image')
  assert.match(auto.text, /session_search/, '会话类没给 session_search')
  const hit = /候选 (\d+) 个/.exec(auto.text)
  assert.ok(hit, `没报候选数：${auto.text}`)
  assert.ok(Number(hit[1]) <= 5, `候选超过 5：${hit[1]}`)
  rememberUserTexts(['zzz', 'qwerty 没有关键词'])
  const none = capabilities({})
  assert.match(none.text, /无相关能力/, `无命中时没说「无相关能力」：${none.text}`)
  assert.doesNotMatch(none.text, /候选 \d+ 个/, '无命中时还硬凑了候选')
  const explicit = capabilities({ query: '封存 归档' })
  assert.match(explicit.text, /archive_search/, '显式 query 没生效')
  assert.doesNotMatch(explicit.text, /自动取自/, '显式 query 被自动取词覆盖了')
  rememberUserTexts([])
  assert.equal(recentUserQuery(), '', '清空后仍有残留')
  return '自动→read_image+session_search；无命中→无相关能力；显式 query 优先'
})

await test('C4', '10 个真实任务词：命中 ≥7，且不许出现不相关工具', () => {
  const cases = [
    { q: '帮我改一下这段代码，加个补丁', want: 'edit', ban: 'web_search' },
    { q: '写日记，记一下今天的事', want: 'write', ban: 'schedule_create' },
    { q: '装个插件，看看 plugin_manager 能用吗', want: 'plugin_manager', ban: 'read_image' },
    { q: '这张截图你看了吗', want: 'read_image', ban: 'memory_search' },
    { q: '在 QQ 上跟朋友说一声', want: 'qq-say', ban: 'archive_search' },
    { q: '把之前的会话找出来', want: 'session_search', ban: 'send_sticker' },
    { q: '这个网页讲什么，抓一下', want: 'read_url', ban: 'soul_tier' },
    { q: '搜一下记忆里有没有这条', want: 'soul_recall', ban: 'plugin_manager' },
    { q: '明天九点提醒我', want: 'schedule_create', ban: 'read_image' },
    { q: '把这堆工具输出清一清，省点 token', want: 'soul_toolout', ban: 'qq-say' },
  ]
  const misses = []
  for (const item of cases) {
    const out = capabilities({ query: item.q })
    if (!out.text.includes(item.want)) misses.push(`${item.q}→缺${item.want}`)
    if (out.text.includes(item.ban)) misses.push(`${item.q}→混入${item.ban}`)
    const count = Number(/候选 (\d+) 个/.exec(out.text)?.[1] ?? 0)
    if (count > 5) misses.push(`${item.q}→候选${count}个`)
  }
  assert.equal(misses.length, 0, misses.join('；'))
  return `${cases.length}/${cases.length} 命中且无混入`
})

// ---------------------------------------------------------------------------
// 三期 A：常驻名单（沉底分）+ preview 只读 + apply 备份/降权/回滚
// ---------------------------------------------------------------------------

const tierDir = join(root, 'tier')
const tierDbPath = join(tierDir, 'memory.db')
mkdirSync(tierDir, { recursive: true })
{
  const db = new DatabaseSync(tierDbPath)
  const cols = 'id text primary key, title text, content text, importance integer not null default 1, keywords text not null default \'[]\', status text not null default \'active\', source_session text, hit_count integer not null default 0, created_at integer not null, updated_at integer not null, last_accessed_at integer'
  for (const table of ['soul', 'user']) db.exec(`create table ${table} (${cols})`)
  db.exec(`create table rules (${cols}, project text)`)
  const now = Date.now()
  const day = 86_400_000
  const insert = (table, row) => {
    const keywords = JSON.stringify(row.keywords ?? [])
    const hitCount = row.hit_count ?? 0
    const createdAt = now - 100 * day
    const updatedAt = now - 50 * day
    const lastAccessed = row.last_accessed_at ?? null
    if (table === 'rules') {
      db.prepare(
        'insert into rules (id, content, importance, keywords, hit_count, created_at, updated_at, last_accessed_at, project) values (?,?,?,?,?,?,?,?,?)',
      ).run(row.id, row.content, row.importance, keywords, hitCount, createdAt, updatedAt, lastAccessed, row.project ?? null)
      return
    }
    db.prepare(
      `insert into ${table} (id, content, importance, keywords, hit_count, created_at, updated_at, last_accessed_at) values (?,?,?,?,?,?,?,?)`,
    ).run(row.id, row.content, row.importance, keywords, hitCount, createdAt, updatedAt, lastAccessed)
  }
  insert('soul', { id: 's1', content: '我是示例助手，喊我小助手', importance: 3 })
  insert('user', { id: 'u1', content: '直接执行，别铺垫，结论在前', importance: 4, hit_count: 6, last_accessed_at: now - 3 * day })
  insert('user', { id: 'u2', content: '很久以前的一条老规矩', importance: 1, last_accessed_at: now - 200 * day })
  insert('user', { id: 'u3', content: `长偏好：${'要多写细节。'.repeat(120)}`, importance: 1 })
  insert('rules', { id: 'r1', content: '全局规则甲：先取证再动手', importance: 3, hit_count: 2, last_accessed_at: now - 10 * day, project: '全局' })
  insert('rules', { id: 'r2', content: '全局规则乙：未验证不写成已修复', importance: 2, last_accessed_at: now - 200 * day, project: null })
  insert('rules', { id: 'r3', content: '全局规则丙 importance=1 不进常驻', importance: 1, project: '全局' })
  insert('rules', { id: 'r4', content: '项目规则：只有 dsh 项目才注入', importance: 3, project: 'dsh' })
  insert('rules', { id: 'r5', content: `长规则：${'必须留证据。'.repeat(90)}`, importance: 3, project: '' })
  insert('rules', { id: 'r6', content: '全局规则丁：corrected 加分', importance: 4, project: 'global' })
  db.close()
}

const tierConfig = normalizeConfig({
  ...config,
  memoryDbPath: tierDbPath,
  stateDir: join(root, 'state-tier'),
  logPath: join(root, 'logs/tier.log'),
  tierBudgetTokens: 600,
})
const tier = createTier({ config: tierConfig })

await test('A1', 'soul_tier preview：口径照 buildInjectionBody、名单 ≤600tok、分数可复算、库字节不变', () => {
  const before = sha256File(tierDbPath)
  const result = tier({ mode: 'preview', budgetTokens: 600 })
  assert.equal(result.ok, true, `preview 失败：${result.text}`)
  assert.equal(sha256File(tierDbPath), before, 'preview 动了库')
  const plan = planForDb(tierDbPath, { budgetTokens: 600 })
  assert.equal(plan.ok, true, '读库失败')
  const ids = plan.rows.map((row) => row.id)
  assert.ok(!ids.includes('r4'), '项目规则 r4 不该进常驻（非全局 scope）')
  assert.ok(!ids.includes('r3'), 'importance<2 的规则 r3 不该进常驻')
  assert.ok(ids.includes('r6') && ids.includes('r5') && ids.includes('r2'), '全局 rules 漏了')
  assert.ok(plan.chars <= plan.budgetChars, `名单 ${plan.chars} 字超预算 ${plan.budgetChars}`)
  for (const row of plan.overflow) {
    assert.ok(plan.chars + row.chars > plan.budgetChars, `${row.id} 本来塞得下却被判超线`)
  }
  for (const row of plan.rows) {
    const again = scoreParts(row, Date.now())
    assert.equal(again.score, row.score, `${row.id} 分数不可复算：${again.score} ≠ ${row.score}`)
  }
  assert.match(result.text, /超线 \d+ 条/, '没报超线条数')
  assert.match(result.text, /降 importance 能移出常驻的 \d+ 条/, '没报降权有效性')
  return `${plan.rows.length} 条 / ${plan.totalChars} 字 ≈ ${plan.tokens}tok；名单 ${plan.listed.length} 条 / ${plan.listedTokens}tok`
})

await test('A2', 'soul_tier apply：不带 confirm 只读拒绝；带 confirm 先备份、只降权不删改 content、给回滚 SQL', () => {
  const before = sha256File(tierDbPath)
  const rejected = tier({ mode: 'apply', budgetTokens: 400 })
  assert.equal(rejected.ok, false, 'apply 没 confirm 竟然通过了')
  assert.equal(sha256File(tierDbPath), before, '被拒绝的 apply 改了库')

  const plan = planForDb(tierDbPath, { budgetTokens: 400 })
  const snapshot = () => {
    const db = new DatabaseSync(tierDbPath, { readOnly: true })
    const out = {}
    for (const table of ['soul', 'user', 'rules']) {
      for (const row of db.prepare(`select id, content, importance, keywords from ${table}`).all()) {
        out[`${table}/${row.id}`] = { content: row.content, importance: row.importance, keywords: row.keywords }
      }
    }
    db.close()
    return out
  }
  const stateBefore = snapshot()
  const applied = tier({ mode: 'apply', budgetTokens: 400, confirm: true })
  assert.equal(applied.ok, true, `apply 失败：${applied.text}`)
  assert.ok(existsSync(applied.backup), `备份不存在：${applied.backup}`)
  assert.ok(applied.changes > 0, '一条都没降权')
  const stateAfter = snapshot()
  for (const key of Object.keys(stateBefore)) assert.equal(stateAfter[key].content, stateBefore[key].content, `${key} 的 content 被改了`)
  const overflowRules = plan.overflow.filter((row) => row.level === 'rules')
  assert.ok(overflowRules.length > 0, '这条用例没造出 rules 超线条目')
  for (const row of overflowRules) {
    const after = stateAfter[`rules/${row.id}`]
    assert.equal(Number(after.importance), Math.max(1, row.importance - 1), `rules/${row.id} 没降权`)
    assert.ok(JSON.parse(after.keywords).includes('沉底'), `rules/${row.id} 没打沉底标记`)
  }
  for (const row of plan.overflow.filter((item) => item.level === 'user')) {
    assert.equal(Number(stateAfter[`user/${row.id}`].importance), row.importance, `user/${row.id} 不该降 importance`)
    assert.ok(JSON.parse(stateAfter[`user/${row.id}`].keywords).includes('沉底'), `user/${row.id} 没打沉底标记`)
  }
  assert.ok(applied.sql.split('\n').filter(Boolean).length >= 1, '没给回滚 SQL')
  const rollback = new DatabaseSync(tierDbPath)
  for (const line of applied.sql.split('\n')) if (line.trim()) rollback.exec(line)
  rollback.close()
  const stateRolled = snapshot()
  for (const key of Object.keys(stateBefore)) {
    assert.equal(Number(stateRolled[key].importance), Number(stateBefore[key].importance), `${key} 回滚后 importance 不对`)
    assert.equal(stateRolled[key].keywords, stateBefore[key].keywords, `${key} 回滚后 keywords 不对`)
  }
  return `降权 ${applied.changes} 条 / 回滚 SQL 还原成功`
})

await test('A3', 'dream 收尾自动跑 tier preview：7 天才一次、只写日志不落库', () => {
  const stateDir = join(root, 'state-tier-hook')
  const logPath = join(root, 'logs/tier-hook.log')
  const hookConfig = { ...tierConfig, stateDir, logPath }
  const first = maybeLogTier(hookConfig, new Date('2026-10-28T12:00:00Z'), true)
  assert.match(first, /^tier=名单\d+\/超线\d+\/字符\d+$/, `日志格式不对：${first}`)
  const again = maybeLogTier(hookConfig, new Date('2026-10-30T12:00:00Z'), true)
  assert.equal(again, '', '7 天内又跑了一次')
  const noDream = maybeLogTier(hookConfig, new Date('2026-11-20T12:00:00Z'), false)
  assert.equal(noDream, '', '非 dream 轮不该跑')
  const weekly = maybeLogTier(hookConfig, new Date('2026-11-20T12:00:00Z'), true)
  assert.match(weekly, /^tier=/, '过了 7 天却没跑')
  return `首跑「${first}」；7 天内跳过；非 dream 跳过；到期再跑`
})

// ---------------------------------------------------------------------------
// 八期 T1：预算单一来源（meow 同源，不许再各自维护常数）
// ---------------------------------------------------------------------------

await test('A4', 'T1 预算来源：显式传参 → profile injectBudgetChars（2200 字≈1538 tok）→ meow 默认 1400 → 兜底 600', () => {
  const dir = join(root, 'profiles')
  mkdirSync(dir, { recursive: true })
  const withBudget = join(dir, 'cordis.patch.yml')
  writeFileSync(
    withBudget,
    [
      '- id: meow-memory',
      '  name: meow-memory',
      '  config:',
      '      injectBudgetChars: 2200',
      "      injectPinIds: 'p1,p2,p3'",
      '',
    ].join('\n'),
    'utf8',
  )
  const noBudget = join(dir, 'cordis-no-budget.yml')
  writeFileSync(noBudget, ['- id: meow-memory', '  name: meow-memory', '  config:', '      enabled: true', ''].join('\n'), 'utf8')

  const fromMeow = resolveTierBudget({ configPaths: [withBudget] })
  assert.equal(fromMeow.source, 'meow')
  assert.equal(fromMeow.chars, 2200)
  assert.equal(fromMeow.tokens, 1538, `2200 字应换算成 1538 tok，实得 ${fromMeow.tokens}`)
  assert.deepEqual(fromMeow.pinIds, ['p1', 'p2', 'p3'], `pin id 没解析出来：${JSON.stringify(fromMeow.pinIds)}`)

  const fromDefault = resolveTierBudget({ configPaths: [noBudget] })
  assert.equal(fromDefault.source, 'meow-default')
  assert.equal(fromDefault.chars, 1400)
  assert.equal(fromDefault.tokens, 979)

  const fromFallback = resolveTierBudget({ configPaths: [join(dir, 'nope.yml')] })
  assert.equal(fromFallback.source, 'fallback')
  assert.equal(fromFallback.tokens, 600)
  assert.equal(fromFallback.chars, 858)

  const fromArg = resolveTierBudget({ configPaths: [withBudget], budgetTokens: 600 })
  assert.equal(fromArg.source, 'arg')
  assert.equal(fromArg.tokens, 600)

  // 集成：normalizeConfig 里默认就该跟着 meow 走（不再写死 600）。
  const cfg = normalizeConfig({ ...config, tierConfigPaths: [withBudget] })
  assert.equal(cfg.tierBudgetTokens, 1538, `normalizeConfig 没跟 meow 同源：${cfg.tierBudgetTokens}`)
  assert.equal(cfg.tierBudgetChars, 2200)
  assert.equal(cfg.tierBudgetSource, 'meow')
  assert.deepEqual(cfg.tierPins, ['p1', 'p2', 'p3'])

  // 显式配置仍是最高优先级（老用户行为不变）。
  // 只覆盖 tokens（700 与旧 chars 不成比例）→ 必须按显式传参，不许回落 profile。
  // 注：如果 tokens/chars 恰好成比例，无法区分「已解析结果」与「用户显式同名值」，按已解析处理。
  const cfg2 = normalizeConfig({ ...config, tierConfigPaths: [withBudget], tierBudgetTokens: 700 })
  assert.equal(cfg2.tierBudgetSource, 'arg')
  assert.equal(cfg2.tierBudgetTokens, 700)
  return `meow 2200 字→1538 tok / 默认 1400 字→979 tok / 兜底 600 tok / 显式传参优先`
})

await test('A5', 'T2 三组分列：rules 进第 1 组带「两次 apply」、user 进第 2 组、pin 进第 3 组且不动', () => {
  const dir = join(root, 'tier-groups')
  mkdirSync(dir, { recursive: true })
  const dbPath = join(dir, 'memory.db')
  const db = new DatabaseSync(dbPath)
  const cols = "id text primary key, content text, importance integer not null default 1, keywords text not null default '[]', status text not null default 'active', hit_count integer not null default 0, created_at integer not null, updated_at integer not null, last_accessed_at integer, corrected integer not null default 0"
  for (const table of ['soul', 'user']) db.exec(`create table ${table} (${cols})`)
  db.exec(`create table rules (${cols}, project text)`)
  const now = Date.now()
  db.prepare('insert into user (id, content, importance, created_at, updated_at) values (?,?,?,?,?)').run(
    'u-g',
    `长用户偏好：${'要多写细节。'.repeat(60)}`,
    3,
    now,
    now,
  )
  db.prepare('insert into rules (id, content, importance, created_at, updated_at, project) values (?,?,?,?,?,?)').run(
    'r-g',
    `长全局规则：${'先取证再动手。'.repeat(60)}`,
    3,
    now,
    now,
    '全局',
  )
  db.close()

  const cfg = normalizeConfig({
    ...config,
    memoryDbPath: dbPath,
    stateDir: join(root, 'state-tier-groups'),
    tierConfigPaths: [join(root, 'profiles', 'cordis.patch.yml')],
    tierPinIds: ['r-g'],
  })
  const cfgNoPin = normalizeConfig({
    ...cfg,
    tierConfigPaths: [join(root, 'profiles', 'cordis.patch.yml')],
    tierPinIds: [],
  })
  // 首行只看「预算来源」：默认跟 meow 走（2200 字 ≈ 1538 tok）。
  const head = createTier({ config: cfg })({ mode: 'preview', limit: 20 })
  assert.equal(head.ok, true, head.text)
  assert.match(
    head.text,
    /目标 ~1538 tok（2200 字 · 来源 meow injectBudgetChars）/,
    `首行没标预算来源：${head.text.split('\n')[0]}`,
  )
  // 三组用 100 tok 的小预算逼出超线（预算口径已被 A4 验过，这里只管分列）。
  const groups = createTier({ config: cfg })({ mode: 'preview', budgetTokens: 100, limit: 20 })
  assert.equal(groups.ok, true, groups.text)
  const i1 = groups.text.indexOf('一、可降权（rules，需两次 apply 才退出）')
  const i2 = groups.text.indexOf('二、降权无效（user / soul，要动只能归档）')
  const i3 = groups.text.indexOf('三、pin 保护，跳过')
  assert.ok(i1 >= 0 && i2 > i1 && i3 > i2, `三组顺序不对：${groups.text}`)
  assert.ok(!groups.text.slice(i1, i2).includes('rules/r-g'), 'pin 住的 rules 不该出现在可降权组')
  assert.ok(groups.text.slice(i2, i3).includes('user/u-g'), '被 pin 时 user 仍应在第 2 组')
  assert.match(groups.text.slice(i3), /r-g（pin id）/, '第 3 组没列出 pin id')

  const noPin = createTier({ config: cfgNoPin })({ mode: 'preview', budgetTokens: 100, limit: 20 })
  const a1 = noPin.text.indexOf('一、可降权（rules，需两次 apply 才退出）')
  const a2 = noPin.text.indexOf('二、降权无效（user / soul，要动只能归档）')
  const a3 = noPin.text.indexOf('三、pin 保护，跳过')
  assert.ok(a1 >= 0 && a2 > a1 && a3 > a2, `不 pin 时三组顺序不对：${noPin.text}`)
  const g1 = noPin.text.slice(a1, a2)
  const g2 = noPin.text.slice(a2, a3)
  assert.match(g1, /rules\/r-g/, `rules 没进第 1 组：${noPin.text}`)
  assert.match(g1, /本次 apply 当下节省 0 tok \/ 再 apply 一次才省 \d+ tok/, `第 1 组缺「两次 apply」文案：${g1}`)
  assert.match(g2, /user\/u-g/, 'user 没进第 2 组')
  assert.match(g2, /降 importance 不进也不出常驻/, '第 2 组缺说明')
  return `三组齐全；pin 的 rules 被跳过、不 pin 时「两次 apply」文案在`
})

await test('A6', 'T3 apply 前置校验：一条注入都减不掉时先拒并要求 confirm，带 confirm 才落库并给备份/回滚', () => {
  const dir = join(root, 'tier-nosave')
  mkdirSync(dir, { recursive: true })
  const dbPath = join(dir, 'memory.db')
  const db = new DatabaseSync(dbPath)
  const cols = "id text primary key, content text, importance integer not null default 1, keywords text not null default '[]', status text not null default 'active', hit_count integer not null default 0, created_at integer not null, updated_at integer not null, last_accessed_at integer, corrected integer not null default 0"
  for (const table of ['soul', 'user']) db.exec(`create table ${table} (${cols})`)
  db.exec(`create table rules (${cols}, project text)`)
  const now = Date.now()
  db.prepare('insert into rules (id, content, importance, created_at, updated_at, project) values (?,?,?,?,?,?)').run(
    'r-3',
    `全是 imp3 的长规则：${'必须留证据。'.repeat(80)}`,
    3,
    now,
    now,
    '全局',
  )
  db.close()
  const cfg = normalizeConfig({ ...config, memoryDbPath: dbPath, stateDir: join(root, 'state-tier-nosave'), tierBudgetTokens: 100 })
  const tier = createTier({ config: cfg })

  const rejected = tier({ mode: 'apply' })
  assert.equal(rejected.ok, false, '没 confirm 竟然落库了')
  assert.match(rejected.text, /本次 apply 不减少任何注入，仅改数据/, `拒绝时没说清「仅改数据」：${rejected.text}`)

  const applied = tier({ mode: 'apply', confirm: true })
  assert.equal(applied.ok, true, `带 confirm 仍失败：${applied.text}`)
  assert.ok(applied.backup && existsSync(applied.backup), `没给备份：${applied.backup}`)
  assert.ok(applied.sql.split('\n').filter(Boolean).length >= 1, '没给回滚 SQL')
  assert.match(applied.text, /本次 apply 不减少任何注入，仅改数据/, '落库后没申报「仅改数据」')
  const after = new DatabaseSync(dbPath, { readOnly: true })
  assert.equal(after.prepare("select importance from rules where id='r-3'").get().importance, 2, 'imp3 没降到 2')
  after.close()
  return `拒绝文案含「仅改数据」；confirm 后 r-3 imp3→2、备份+回滚 SQL 齐全`
})

await test('A7', 'T4 injectBudgetChars:0 = 关闭预算 = 全量注入（不许被 100 下限夹住、也不许回落 1400）', () => {
  const dir = join(root, 'profiles-off')
  mkdirSync(dir, { recursive: true })
  const offYml = join(dir, 'cordis.patch.yml')
  writeFileSync(offYml, ['- id: meow-memory', '  name: meow-memory', '  config:', '      injectBudgetChars: 0', ''].join('\n'), 'utf8')

  const off = resolveTierBudget({ configPaths: [offYml] })
  assert.equal(off.source, 'off', `0 应解析成「关闭预算」，实得 ${off.source}`)
  assert.equal(off.chars, 0, `0 字被改写成 ${off.chars}`)
  assert.equal(off.tokens, 0, `0 被夹成 ${off.tokens} tok`)
  assert.match(off.note, /预算关闭/, `来源文案不对：${off.note}`)

  const cfg = normalizeConfig({ ...config, memoryDbPath: tierDbPath, stateDir: join(root, 'state-off'), tierConfigPaths: [offYml] })
  assert.equal(cfg.tierBudgetSource, 'off')
  assert.equal(cfg.tierBudgetTokens, 0)

  const preview = createTier({ config: cfg })({ mode: 'preview', limit: 50 })
  assert.equal(preview.ok, true, preview.text)
  assert.match(preview.text, /目标：预算关闭（0 = 不限，全量注入）/, `首行没写关闭：${preview.text.split('\n')[0]}`)
  const all = planForDb(tierDbPath, { budgetChars: 0, budgetOff: true })
  assert.equal(all.overflow.length, 0, `预算关闭却还有超线 ${all.overflow.length} 条`)
  assert.equal(all.listed.length, all.rows.length, `预算关闭应全量入名单：${all.listed.length}/${all.rows.length}`)

  // 显式传参 0 也当关闭，不许被夹成 100 tok。
  const explicit0 = createTier({
    config: normalizeConfig({ ...config, memoryDbPath: tierDbPath, stateDir: join(root, 'state-off2') }),
  })({ mode: 'preview', budgetTokens: 0, limit: 50 })
  assert.equal(explicit0.ok, true, explicit0.text)
  assert.match(explicit0.text, /目标：预算关闭（0 = 不限，全量注入）/, `显式 0 没当关闭：${explicit0.text.split('\n')[0]}`)
  return `profile 0 → off（0 tok / 0 字）；首行「预算关闭」；名单=全库、超线 0；显式 0 同样生效`
})

// ---------------------------------------------------------------------------
// 十期：存量快照瘦身（surface replace）——用自建小日志当靶子
// ---------------------------------------------------------------------------

import { zstdCompressSync } from 'node:zlib'
import {
  applySurfaceReplace,
  applyViaSession,
  decodeSessionLog,
  foldSurface,
  planSurfaceReplace,
  renderSurfacePlan,
  surfaceStatsOf,
  textOf,
} from './core/surface.mjs'

const surfDir = join(root, 'surface')
mkdirSync(surfDir, { recursive: true })

const soulText = (tag) => `【魂引 · 人格】\n身份：示例助手（${tag}）\n${'人格行。'.repeat(30)}`
const memText = (tag) => `===== 长期记忆 =====\n${tag}\n${'记忆正文。'.repeat(60)}`

/** 造一份最小会话日志：多帧 zstd，一条事件一帧（和 DSH 的追加写法一致）。 */
function writeSessionLog(dirName, events) {
  const dir = join(surfDir, dirName)
  mkdirSync(dir, { recursive: true })
  const file = join(dir, 'session.v4.jsonl.zstd')
  writeFileSync(file, Buffer.concat(events.map((ev) => zstdCompressSync(Buffer.from(`${JSON.stringify(ev)}\n`, 'utf8')))))
  return file
}

function fixtureEvents() {
  let seq = 0
  const mk = (type, data) => ({ type, seq: seq++, time: 1_700_000_000_000 + seq, data, surfaceOp: 'append' })
  return [
    mk('system/message', { message: { role: 'system', content: [{ type: 'text', text: 'You are an agent.' }] } }),
    mk('user/message', { content: [{ type: 'text', text: '真实用户消息：做这个任务' }], source: { kind: 'user' }, role: 'user', id: 'u1' }),
    mk('user/message', { content: [{ type: 'text', text: soulText('第1轮') }], source: { kind: 'soul' }, role: 'user', id: 's1' }),
    mk('user/message', { content: [{ type: 'text', text: memText('第1轮') }], source: { kind: 'plugin:meow-memory' }, role: 'user', id: 'm1' }),
    // 中间隔一条真实用户消息 → 必须断成两段，不许跨过去
    mk('user/message', { content: [{ type: 'text', text: '真实用户消息：继续' }], source: { kind: 'user' }, role: 'user', id: 'u2' }),
    mk('user/message', { content: [{ type: 'text', text: soulText('第2轮') }], source: { kind: 'soul' }, role: 'user', id: 's2' }),
    mk('user/message', { content: [{ type: 'text', text: memText('第2轮') }], source: { kind: 'plugin:meow-memory' }, role: 'user', id: 'm2' }),
    mk('assistant/message', { message: { role: 'assistant', content: [{ type: 'tool-call', name: 'read' }] } }),
    mk('tool/result', { message: { role: 'tool', content: [{ type: 'text', text: 'ok' }] } }),
    mk('user/message', { content: [{ type: 'text', text: '真实用户消息：再继续' }], source: { kind: 'user' }, role: 'user', id: 'u3' }),
    mk('user/message', { content: [{ type: 'text', text: soulText('最新') }], source: { kind: 'soul' }, role: 'user', id: 's3' }),
    mk('user/message', { content: [{ type: 'text', text: memText('最新') }], source: { kind: 'plugin:meow-memory' }, role: 'user', id: 'm3' }),
  ]
}

await test('S1', 'surface dry-run：只认魂引/记忆两种谓词、保留最新各一条、相邻合成一段、收益按「遮掉－替换桩」算', () => {
  const file = writeSessionLog('dry', fixtureEvents())
  const decoded = decodeSessionLog(file)
  const plan = planSurfaceReplace(decoded.events)
  assert.deepEqual(plan.problems, [], `fold 有问题：${plan.problems.join('；')}`)
  assert.equal(plan.candidates.length, 6, `候选应 6 条（3 魂引 + 3 记忆），实得 ${plan.candidates.length}`)
  assert.deepEqual(plan.keep.map((row) => row.seq).sort((a, b) => a - b), [10, 11], `保留应是最新魂引 seq10 与最新记忆 seq11`)
  assert.equal(plan.maskable.length, 4, `拟遮应 4 条，实得 ${plan.maskable.length}`)
  assert.equal(plan.ranges.length, 2, `被真实用户消息隔开应断成 2 段，实得 ${plan.ranges.length}`)
  assert.deepEqual(
    plan.ranges.map((range) => range.rows.length),
    [2, 2],
    '每段 2 条',
  )
  assert.equal(plan.pairingOk, true, '切点应 balanced')
  const stubTokens = plan.ranges.length * estimateTokens(plan.ranges[0].stub)
  assert.equal(plan.tokensNet, plan.tokensSaved - plan.stubTokens, '净省应等于遮掉减替换桩')
  assert.ok(plan.tokensNet > 0, '净省应大于 0')
  assert.equal(stubTokens > 0, true)
  // 真实用户消息、system、tool 不在候选里
  const maskedKinds = plan.maskable.map((row) => decoded.events.find((ev) => ev.seq === row.seq).data.source.kind)
  assert.deepEqual([...new Set(maskedKinds)].sort(), ['plugin:meow-memory', 'soul'], `遮到了不该遮的：${maskedKinds}`)
  const text = renderSurfacePlan(plan, { session: 'dry' })
  assert.match(text, /范围检查：2 段连续区间，区间内 100% 是同谓词节点 ✓/)
  assert.match(text, /tool 配对检查：balanced ✓/)
  assert.match(text, /合计可省 ≈ [\d,]+ tok\/轮/)
  return `候选 6 / 拟遮 4 / 2 段 / 净省 ${plan.tokensNet} tok`
})

await test('S2', 'surface apply：没 confirm 拒、刚写过拒；带 confirm 才备份+写入，写后自检全绿且原文一字不动', () => {
  const file = writeSessionLog('apply', fixtureEvents())
  const events = decodeSessionLog(file).events
  const plan = planSurfaceReplace(events)
  const before = readFileSync(file)

  const noConfirm = applySurfaceReplace(file, plan, { quietMs: 0 })
  assert.equal(noConfirm.ok, false, '没 confirm 竟然写了')
  assert.match(noConfirm.error, /confirm/, `拒绝理由不对：${noConfirm.error}`)

  const tooFresh = applySurfaceReplace(join(writeSessionLog('apply-fresh', fixtureEvents())), plan, { confirm: true })
  assert.equal(tooFresh.ok, false, '刚写完的日志（疑似在跑）不该被写')
  assert.match(tooFresh.error, /还在写|拒绝写入/, `提示不对：${tooFresh.error}`)

  // 复现 CI 上栽的坑：文件系统 mtime 精度比 Date.now() 粗，同一毫秒内写入的文件
  // 可能被记成「未来 1ms」，age 变负数，`age < quietMs` 会误判成正在运行。
  // quietMs:0 必须表示「不检查」，不受负 age 影响。
  utimesSync(file, new Date(), new Date(Date.now() + 5000))
  const applied = applySurfaceReplace(file, plan, { confirm: true, quietMs: 0 })
  assert.equal(applied.ok, true, `apply 失败：${applied.error ?? applied.verify?.problems?.join('；')}`)
  assert.ok(applied.backup && existsSync(applied.backup), '没留备份')
  assert.equal(Buffer.compare(readFileSync(applied.backup), before), 0, '备份内容必须与写前逐字节一致')
  assert.equal(applied.appended.length, 2, `应追加 2 条 replace，实得 ${applied.appended.length}`)

  const after = decodeSessionLog(file).events
  assert.equal(after.length, events.length + 2, '事件数应为原数 + 2')
  const afterBySeq = new Map(after.map((ev) => [ev.seq, ev]))
  for (const ev of events) {
    assert.equal(JSON.stringify(afterBySeq.get(ev.seq)), JSON.stringify(ev), `seq ${ev.seq} 的原文被改了`)
  }
  const fold = foldSurface(after)
  assert.deepEqual(fold.problems, [], `写后 fold 有问题：${fold.problems.join('；')}`)
  const onSurface = fold.nodes.map((seq) => afterBySeq.get(seq))
  assert.equal(onSurface.filter((ev) => textOf(ev).startsWith('【魂引 · 人格】')).length, 1, '魂引应只剩最新一条')
  assert.equal(onSurface.filter((ev) => textOf(ev).startsWith('===== 长期记忆 =====')).length, 1, '记忆应只剩最新一条')
  assert.equal(onSurface.filter((ev) => textOf(ev).startsWith('真实用户消息')).length, 3, '真实用户消息不许动')
  assert.equal(
    onSurface.filter((ev) => textOf(ev).startsWith('【已折叠】')).length,
    2,
    '两个区间应各留一条替换桩',
  )
  const v = applied.verify
  assert.equal(v.ok, true, `自检失败：${v.problems.join('；')}`)
  assert.equal(v.pairing, true, '切点配对自检应为真')
  assert.ok(v.surfaceTokens < v.tokensBefore, `surface tok 应下降：${v.tokensBefore} → ${v.surfaceTokens}`)
  return `拒绝 2 次；写入 2 段；原文逐字节一致；surface ${v.tokensBefore} → ${v.surfaceTokens} tok`
})

await test('S3', 'surface 回滚演练：还原备份后计划与写入前完全一致（这是唯一可靠的回滚）', () => {
  const file = join(surfDir, 'apply', 'session.v4.jsonl.zstd')
  const backups = readdirSync(surfDir + '/apply').filter((name) => name.includes('.bak-surface-'))
  assert.equal(backups.length, 1, `备份应恰好 1 份，实得 ${backups.length}`)
  const backup = join(surfDir, 'apply', backups[0])
  copyFileSync(backup, file)
  const after = planSurfaceReplace(decodeSessionLog(file).events)
  assert.equal(after.candidates.length, 6, `回滚后候选应回到 6，实得 ${after.candidates.length}`)
  assert.equal(after.maskable.length, 4, `回滚后拟遮应回到 4，实得 ${after.maskable.length}`)
  assert.equal(after.tokensNet > 0, true, '回滚后净省应恢复为正数')
  assert.equal(foldSurface(decodeSessionLog(file).events).replacements.length, 0, '回滚后不该还剩 replace')
  return `备份 ${basename(backup)} 还原后：候选 ${after.candidates.length} / 拟遮 ${after.maskable.length} / replace 0`
})

await test('S4', 'soul_surface 走会话 API：append 后宿主 surface 里旧快照消失、桩可再次成为候选', () => {
  /** 假会话：只实现 surface / snapshotEvents / append 三件事，fold 用同一个 foldSurface 复算。 */
  class FakeSession {
    constructor(events) {
      this.log = events.map((event) => ({ ...event }))
      this.nextSeq = this.log.reduce((max, event) => Math.max(max, event.seq), -1) + 1
      this.id = 'fake-session'
    }
    get surface() {
      return { nodes: foldSurface(this.log).nodes }
    }
    snapshotEvents() {
      return this.log.map((event) => ({ ...event }))
    }
    append(type, data, opts = {}) {
      const event = { type, seq: this.nextSeq++, time: 1_700_000_100_000, data, surfaceOp: opts.surfaceOp, sourceEventSeqs: opts.sourceEventSeqs }
      this.log.push(event)
      return event
    }
  }

  const session = new FakeSession(fixtureEvents())
  const plan = planSurfaceReplace(session.snapshotEvents())
  assert.equal(plan.ranges.length, 2, `夹具应有 2 段，实得 ${plan.ranges.length}`)
  const before = surfaceStatsOf(session)
  assert.equal(before.soul, 3, '写入前应有 3 条魂引在 surface 上')

  const refused = applyViaSession(session, plan, { confirm: false })
  assert.equal(refused.ok, false, '没 confirm 竟然写了')
  assert.match(refused.error, /confirm/, `拒绝理由不对：${refused.error}`)

  const applied = applyViaSession(session, plan, { confirm: true })
  assert.equal(applied.ok, true, `apply 失败：${applied.error ?? applied.problems.join('；')}`)
  assert.equal(applied.appended.length, 2, `应追加 2 条，实得 ${applied.appended.length}`)
  assert.deepEqual(applied.stillOn, [], `宿主 surface 里还剩被遮节点：${applied.stillOn}`)
  assert.ok(applied.after.tokens < applied.before.tokens, `surface tok 应下降：${applied.before.tokens} → ${applied.after.tokens}`)
  assert.equal(applied.after.soul, 1, '魂引应只剩最新一条')
  assert.equal(applied.after.memory, 1, '记忆应只剩最新一条')
  assert.equal(applied.after.stub, 2, '两个区间各留一条桩')

  // 桩已进日志 → 下一次折叠必须把桩也算进候选（否则桩永远留着）
  const plan2 = planSurfaceReplace(session.snapshotEvents())
  assert.equal(plan2.candidates.filter((row) => row.kind === 'stub').length, 2, '桩没进候选')
  return `拒 1 次；写入 2 段；surface ${applied.before.tokens}→${applied.after.tokens} tok；魂引/记忆各剩 1；桩进候选`
})

// ---------------------------------------------------------------------------
// 十二期：关系层 / 情绪（只读、不进记忆库、正文不常驻）
// ---------------------------------------------------------------------------

const relationsDir = join(root, 'relations')
mkdirSync(relationsDir, { recursive: true })
writeFileSync(join(relationsDir, '2026-10-29.md'), ['# 关系层 · 2026-10-29', '', '- 旧的一条（2026-10-29）', ''].join('\n'), 'utf8')
const tenItems = Array.from({ length: 10 }, (_, i) => `- 第 ${i + 1} 条阈值（2026-10-30）`)
writeFileSync(join(relationsDir, '2026-10-30.md'), ['# 关系层 · 2026-10-30', '', ...tenItems, '', '> 注释行不算条目'].join('\n'), 'utf8')

await test('S5', 'readRelations：按文件名倒序取最新一份、只收 `- ` 条目、≤8 条、空目录不炸', () => {
  const found = readRelations(relationsDir)
  assert.equal(found.ok, true, '读取失败')
  assert.equal(basename(found.file), '2026-10-30.md', `没取最新那份：${found.file}`)
  assert.equal(found.date, '2026-10-30', `日期没解析出来：${found.date}`)
  assert.equal(found.items.length, RELATIONS_CAP, `应截到 ${RELATIONS_CAP} 条，实得 ${found.items.length}`)
  assert.ok(found.items.every((item) => !item.startsWith('#') && !item.startsWith('>')), '把注释/标题当成条目了')
  const empty = readRelations(join(root, 'relations-empty'))
  assert.equal(empty.ok, true, '空目录应 ok=true')
  assert.equal(empty.items.length, 0, '空目录不该有条目')
  return `取 ${basename(found.file)} / ${found.items.length} 条（原始 10 条截到 8）/ 空目录 ok`
})

await test('S6', 'soul_relations / soul_mood：真调 execute、合 schema；没文件给「未记录」；正文不进魂引', async () => {
  const relationsConfig = normalizeConfig({ ...config, relationsDir, moodPath: join(root, 'no-mood.md') })
  const tools = createTools(relationsConfig)
  const rel = tools.find((tool) => tool.name === 'soul_relations')
  const mood = tools.find((tool) => tool.name === 'soul_mood')
  assert.ok(rel && mood, '两个新工具没注册')
  const relOut = await rel.execute({ limit: 3 })
  assertSchemaValue(relOut, rel.output.schema, 'soul_relations')
  assert.equal(relOut.ok, true, relOut.text)
  assert.equal(relOut.count, 3, `limit=3 应回 3 条，实得 ${relOut.count}`)
  assert.match(relOut.text, /第 1 条阈值/, `正文没带出来：${relOut.text}`)
  const moodOut = await mood.execute({})
  assertSchemaValue(moodOut, mood.output.schema, 'soul_mood')
  assert.match(moodOut.text, /未记录/, `没文件时应说未记录：${moodOut.text}`)

  const moodPath = join(root, 'mood.md')
  writeFileSync(moodPath, 'at: 2026-10-30 07:40\nmood: 平静，有点困\ncarry: 十一期刚验收', 'utf8')
  const withMood = createTools(normalizeConfig({ ...config, relationsDir, moodPath }))
  const moodOut2 = await withMood.find((tool) => tool.name === 'soul_mood').execute({})
  assert.match(moodOut2.text, /有点困/, `mood 没读出来：${moodOut2.text}`)

  const soulText = composeSoul(parseSoul(readFileSync(config.soulPath, 'utf8')), { now: new Date('2026-10-30T07:40:00+08:00') }).text
  assert.match(soulText, /soul_relations\(\)/, `魂引缺关系层入口：${soulText}`)
  assert.ok(!soulText.includes('第 1 条阈值'), '关系层正文漏进魂引了')
  return `relations 3/3 条 · mood 未记录→有文件都通 · 魂引入口在、正文没漏`
})

await test('S7', 'appendRelation / writeMood：写得进读得回、同条去重、满 8 条拒写、mood 只改给的键', () => {
  const dir = join(root, 'relations-write')
  const first = appendRelation(dir, '不替纳做决定', { now: new Date('2026-11-24T10:00:00') })
  assert.equal(first.ok, true, `首条应写成功：${first.note}`)
  assert.equal(first.wrote, true)
  assert.equal(first.count, 1)
  assert.ok(existsSync(join(dir, '2026-11-24.md')), '当天文件没建出来')
  const again = appendRelation(dir, '不替纳做决定', { now: new Date('2026-11-24T10:00:00') })
  assert.equal(again.wrote, false, '同一条应去重')
  assert.match(again.note, /已经在了/)
  const second = appendRelation(dir, '不把「怕被嫌」当默认', { now: new Date('2026-11-24T10:00:00') })
  assert.equal(second.count, 2)
  const read = readRelations(dir)
  assert.equal(read.items.length, 2, `读回应有 2 条，实得 ${read.items.length}`)
  assert.ok(read.items.every((item) => /（2026-11-24）$/.test(item)), `条目应带日期：${read.items.join(' | ')}`)
  for (let i = 0; i < 6; i += 1) appendRelation(dir, `第 ${i + 3} 条`, { now: new Date('2026-11-24T10:00:00') })
  const full = appendRelation(dir, '超了', { now: new Date('2026-11-24T10:00:00') })
  assert.equal(full.ok, false, '满 8 条应拒写')
  assert.match(full.note, /上限/)
  const forced = appendRelation(dir, '硬写', { now: new Date('2026-11-24T10:00:00'), force: true })
  assert.equal(forced.ok, true, `force 应能写：${forced.note}`)
  assert.equal(forced.count, 9)

  const moodFile = join(root, 'mood-write.md')
  const wrote = writeMood(moodFile, { mood: '有点累，但踏实', carry: '明天晚上空着', now: new Date('2026-11-24T21:00:00') })
  assert.equal(wrote.ok, true, `mood 应写成功：${wrote.note}`)
  assert.match(wrote.text, /at: 2026-11-24 21:00/)
  assert.match(wrote.text, /mood: 有点累/)
  const patched = writeMood(moodFile, { carry: '只改 carry' })
  assert.match(patched.text, /mood: 有点累/, '只给 carry 不该丢 mood')
  assert.match(patched.text, /carry: 只改 carry/)
  assert.equal(writeMood(moodFile, { mood: '长'.repeat(700) }).ok, false, '超 600 字应拒写')
  return `写 ${forced.count} 条 · 去重/上限/force 都通 · mood 三键可单改`
})

await test('S8', 'soul_relations / soul_mood 写分支：execute 真写、schema 合、读回一致', async () => {
  const tools = createTools(normalizeConfig({ ...config, relationsDir: join(root, 'relations-tool'), moodPath: join(root, 'mood-tool.md') }))
  const rel = tools.find((tool) => tool.name === 'soul_relations')
  const mood = tools.find((tool) => tool.name === 'soul_mood')
  const relOut = await rel.execute({ add: '工具层写一条', date: '2026-11-24' })
  assertSchemaValue(relOut, rel.output.schema, 'soul_relations(add)')
  assert.equal(relOut.wrote, true, `工具写关系层失败：${relOut.text}`)
  const relRead = await rel.execute({})
  assert.match(relRead.text, /工具层写一条/, `读不回刚写的：${relRead.text}`)
  const moodOut = await mood.execute({ mood: '工具层写心情', carry: '带一句' })
  assertSchemaValue(moodOut, mood.output.schema, 'soul_mood(mood)')
  assert.equal(moodOut.wrote, true, `工具写 mood 失败：${moodOut.text}`)
  const moodRead = await mood.execute({})
  assert.match(moodRead.text, /工具层写心情/)
  return '写分支 execute 通 · 读回一致'
})

// ---------------------------------------------------------------------------
// 一期 A（魂引预算可见性）：只观测、不改行为
// ---------------------------------------------------------------------------

await test('O1', 'measureRequestBudget：soul / snapshot / inject / conv 四笔账，fixed=前三者', () => {  const snapshotText = `===== 长期记忆 =====\n${'记忆内容。'.repeat(200)}`
  const messages = [
    { id: 's1', role: 'user', content: [{ type: 'text', text: '魂引'.repeat(20) }], source: { kind: 'soul' } },
    {
      id: 'snap-1',
      role: 'user',
      content: [{ type: 'text', text: snapshotText }],
      source: {
        kind: 'plugin:meow-memory',
        form: 'snapshot',
        sections: [
          { name: '__meta__', text: '{"kind":"hit","ids":["m1"]}' },
          { name: '长期记忆', text: snapshotText },
        ],
      },
    },
    { id: 'clock-1', role: 'user', content: [{ type: 'text', text: '时间行'.repeat(10) }], source: { kind: 'time-context', form: 'snapshot' } },
    { id: 'u1', role: 'user', content: [{ type: 'text', text: '早' }], source: { kind: 'user' } },
  ]
  const got = measureRequestBudget(messages)
  assert.equal(got.soul, estimateTokens('魂引'.repeat(20)), `soul 记错：${got.soul}`)
  assert.ok(got.snapshot > 1000, `快照没被认出来（${got.snapshot}）`)
  // 这条是一期 A 的真 bug：time-context 也带 form:'snapshot'，以前被算进快照，现在必须算 inject。
  assert.ok(got.inject > 0, `time-context 应算注入、不该算快照：inject=${got.inject} snapshot=${got.snapshot}`)
  assert.ok(got.conversation > 0 && got.conversation < 20, `conv 记错：${got.conversation}`)
  assert.equal(got.fixed, got.soul + got.snapshot + got.inject, `fixed 对不上：${JSON.stringify(got)}`)
  assert.ok(Math.abs(got.total - (got.fixed + got.conversation)) <= 1, `合计对不上：${JSON.stringify(got)}`)
  return `soul=${got.soul} snapshot=${got.snapshot} inject=${got.inject} conv=${got.conversation} fixed=${got.fixed}`
})

await test('O2', 'pre-step 观测：快照进 observed=，但 before= 口径不变、快照不被吞', async () => {
  const logPath = join(root, 'logs/observed.log')
  rmSync(logPath, { force: true })
  const snapshotText = `===== 长期记忆 =====\n${'记忆内容。'.repeat(250)}`
  const handler = createPreStepHandler({
    config: normalizeConfig({ ...config, logPath }),
    now: () => new Date('2026-10-28T08:20:00+08:00'),
    pendingLoader: () => [],
  })
  const decision = await handler(fakePayload(1), async () => ({
    kind: 'enter',
    messages: [
      {
        id: 'snap-1',
        role: 'user',
        content: [{ type: 'text', text: snapshotText }],
        source: { kind: 'plugin:meow-memory', form: 'snapshot', sections: [{ name: '__meta__', text: '{"kind":"initial","ids":["m1"]}' }] },
      },
      { id: 'user-1', role: 'user', content: [{ type: 'text', text: '帮我看看这个' }], source: { kind: 'user' } },
    ],
  }))
  const line = readFileSync(logPath, 'utf8').trim().split(/\r?\n/).pop()
  const match = /before=(\d+)tok .*observed=soul:(\d+) snapshot:(\d+) inject:(\d+) conv:(\d+) fixed:(\d+) total:(\d+)tok/.exec(line)
  assert.ok(match, `日志里没有 observed=：${line}`)
  const before = Number(match[1])
  const snapshot = Number(match[3])
  const fixed = Number(match[6])
  assert.ok(snapshot > 1000, `快照没进 observed（${snapshot}）：${line}`)
  assert.ok(before < snapshot, `before=${before} 含了快照，旧口径被改了`)
  assert.ok(fixed >= snapshot, `fixed 应含快照：fixed=${fixed}`)
  assert.ok(decision.messages.some((m) => m?.source?.kind === 'plugin:meow-memory'), '快照被吞了（不该改行为）')
  assert.match(line, /hist=0\/0\/0/, `历史计数应为本轮之外为 0（本轮快照不重复计入）：${line}`)
  return `before=${before} observed.snapshot=${snapshot} fixed=${fixed}`
})

// ---------------------------------------------------------------------------
// 二期 B（分级常驻 / 旧快照清理 / 周检探针）
// ---------------------------------------------------------------------------

function snapshotMessage(kind, ids, text = '===== 长期记忆 =====\n内容') {
  return {
    role: 'user',
    content: [{ type: 'text', text }],
    source: {
      kind: 'plugin:meow-memory',
      form: 'snapshot',
      sections: [
        { name: '__meta__', text: JSON.stringify({ kind, ids }) },
        { name: '长期记忆', text },
      ],
    },
  }
}

await test('T1', 'snapshotMetaOf / countSnapshots：从 __meta__ 读 kind，不靠 id 前缀猜', () => {
  const events = [
    { type: 'user/message', data: { message: snapshotMessage('initial', ['a']) } },
    { type: 'user/message', data: { message: snapshotMessage('hit', ['b']) } },
    { type: 'user/message', data: { message: snapshotMessage('hit', ['c']) } },
    { type: 'user/message', data: { message: { role: 'user', content: [{ type: 'text', text: '普通一句' }], source: { kind: 'user' } } } },
  ]
  const counts = countSnapshots(events)
  assert.equal(counts.initial, 1, `initial 记错：${JSON.stringify(counts)}`)
  assert.equal(counts.hit, 2, `hit 记错：${JSON.stringify(counts)}`)
  assert.deepEqual(snapshotMetaOf(snapshotMessage('hit', ['b']))?.ids, ['b'])
  assert.equal(snapshotMetaOf({ source: { kind: 'user' } }), null, '普通消息不该有 meta')
  return `hist=${counts.initial}/${counts.reinjection}/${counts.hit}`
})

await test('T2', 'planSnapshotPrune：历史 hit 满 2 后，本轮新 hit 被丢（只丢本轮，不碰历史）', () => {
  const full = planSnapshotPrune({ hit: 2 }, [{ kind: 'hit', ids: ['new'] }])
  assert.deepEqual(full.keep, [false])
  assert.equal(full.dropped.length, 1)
  assert.deepEqual(full.dropped[0].ids, ['new'])
  const room = planSnapshotPrune({ hit: 1 }, [{ kind: 'hit', ids: ['new'] }])
  assert.deepEqual(room.keep, [true])
  const initial = planSnapshotPrune({ initial: 1 }, [{ kind: 'initial', ids: ['x'] }])
  assert.deepEqual(initial.keep, [false], 'initial 只许 1 条')
  const reinj = planSnapshotPrune({ reinjection: 1 }, [{ kind: 'reinjection', ids: ['x'] }])
  assert.deepEqual(reinj.keep, [false], 'reinjection 只许 1 条')
  return `hit 满→${JSON.stringify(full.keep)} / 未满→${JSON.stringify(room.keep)}`
})

await test('T3', 'detectSnapshotDrift：常驻快照里出现项目/话题正文要被抓到（hit 不算常驻）', () => {
  const clean = snapshotMessage('hit', ['a'], '===== 长期记忆 =====\n【关于你】\n- 人格见 soul.md')
  assert.deepEqual(detectSnapshotDrift([clean]), [], '干净快照被误判')
  const hitFat = snapshotMessage('hit', ['a'], '===== 长期记忆 =====\n[dsh : project] MVP 跑通')
  assert.deepEqual(detectSnapshotDrift([hitFat]), [], 'hit 是按需命中，不该按常驻口径报变胖')
  const initialFat = snapshotMessage('initial', ['a'], '===== 长期记忆 =====\n[dsh : project] MVP 跑通')
  assert.deepEqual(detectSnapshotDrift([initialFat]), ['project'], 'initial 变胖没被抓到')
  const reinjFat = snapshotMessage('reinjection', ['a'], '===== 长期记忆 =====\n[全局 : lesson] 教训')
  assert.deepEqual(detectSnapshotDrift([reinjFat]), ['lesson'], 'reinjection 变胖没被抓到')
  return '干净=[] / hit=[] / initial=[project] / reinjection=[lesson]'
})

// ---------------------------------------------------------------------------
// S 系列：魂引拆分（第一阶段只测纯函数，`agent/pre-step` 仍走 legacy）
// ---------------------------------------------------------------------------

const SPLIT_SOUL = {
  raw: 'fixture',
  sha256: 'fixture-sha',
  preamble: [],
  sections: {
    身份: ['我是蓝汐。', '用户叫伊纳。'],
    认知: ['先取证再下结论。', '人比任务重。'],
    禁令: ['不虚构已验证。', '不写凭据。'],
    外交: ['群聊只闲聊。'],
    反哺: [],
  },
}

const SPLIT_AT = new Date('2026-11-04T22:00:00+08:00')
const SPLIT_ROUTER = ['改配置先读 rules/verification.md', '争论先取证', '其余路由行']

await test('SP1', '稳定段不含时间/工作区/未结/分区：同一输入两次逐字节相同', () => {
  const input = { soul: SPLIT_SOUL, router: SPLIT_ROUTER, maxTokens: 1000 }
  const a = composeSoulStable(input)
  const b = composeSoulStable(input)
  assert.equal(a.text, b.text, '同样输入两次渲染不一致（稳定段里混进了可变内容）')
  assert.ok(!/\d{4}-\d{2}-\d{2}/.test(a.text), '稳定段里出现了日期')
  assert.ok(!a.text.includes('【现在在哪】'), '稳定段里出现了【现在在哪】')
  assert.ok(!a.text.includes('未结'), '稳定段里出现了未结计数')
  assert.ok(!a.text.includes('【分区】'), '稳定段里出现了分区计数')
  assert.ok(a.text.includes('身份：') && a.text.includes('认知：') && a.text.includes('禁令：'), '三节被整节丢了')
  assert.ok(a.text.includes('verification.md'), '安全路由没进去')
  return `tokens=${a.tokens} take=${a.take} 两路一致`
})

await test('SP2', '动态段随时间/工作区变化，且渲染出时间与未结计数', () => {
  const base = {
    at: SPLIT_AT,
    timeZone: 'Asia/Shanghai',
    workspace: 'D:\\ws',
    pending: ['甲', '乙'],
    zones: [{ zone: 'work', count: 334, tags: ['工作'] }],
    memoryHeads: ['记忆一：先取证'],
  }
  const first = composeSoulState(base)
  const later = composeSoulState({ ...base, at: new Date('2026-11-04T23:30:00+08:00') })
  const moved = composeSoulState({ ...base, workspace: 'E:\\other' })
  assert.notEqual(first.text, later.text, '换时间后动态段没变')
  assert.notEqual(first.text, moved.text, '换工作区后动态段没变')
  assert.equal(first.key, later.key, '只换时间不该改变状态内容指纹')
  assert.notEqual(first.key, moved.key, '换工作区应改变状态内容指纹')
  assert.ok(later.text.includes('2026-11-04 23:30'), '时间没渲染出来')
  assert.ok(first.text.includes('未结 2 条'), '未结计数没渲染出来')
  assert.ok(first.text.includes('work 334'), '分区计数没渲染出来')
  return `${first.chars}字·${first.tokens}tok`
})

await test('SP3', '动态段：pinned 正文进不来，lesson 头只有 1 条，两级预算都硬守', () => {
  const out = composeSoulState({
    at: SPLIT_AT,
    timeZone: 'Asia/Shanghai',
    workspace: 'D:\\ws\\a-very-long-workspace-name-for-state-segment-test',
    pending: ['1', '2', '3', '4', '5'],
    zones: [
      { zone: 'work', count: 334, tags: ['工作', '工具'] },
      { zone: 'misc', count: 23, tags: ['杂'] },
    ],
    // 2026-11-04 伊纳拍板：pinned 正文归 meow，state 只留 lesson 头 1 条。
    memoryHeads: ['记忆一：这条 pinned 正文不该再进 state', '记忆二：也不该'],
    lessonHead: '一条很长的教训正文，用于验证 40 字硬截不会把动态段撑爆，后面还有更多填充文字',
    maxTokens: 120,
  })
  assert.ok(out.chars <= SOUL_STATE_MAX_CHARS, `动态段 ${out.chars} 字，超了 ${SOUL_STATE_MAX_CHARS}`)
  assert.ok(out.tokens <= 120, `动态段 ${out.tokens}tok，超了默认 120 预算（token 截没生效）`)
  assert.ok(out.text.includes('一条很长的教训正文'), 'lesson 头没进 state')
  assert.ok(!out.text.includes('记忆一'), 'pinned 正文混进 state 了')
  assert.ok(out.step.lesson <= 1, `lesson 放了 ${out.step.lesson} 条，口径是 1 条`)
  // 极端预算：token 截必须真的按 token 收，不能只守字数
  const tiny = composeSoulState({
    at: SPLIT_AT,
    timeZone: 'Asia/Shanghai',
    workspace: 'D:\\ws',
    pending: ['1', '2', '3'],
    zones: [{ zone: 'work', count: 334, tags: ['工作'] }],
    lessonHead: '一条很长的教训正文，用来把动态段撑到超过三十个 token 的预算',
    maxTokens: 30,
  })
  assert.ok(tiny.tokens <= 30, `maxTokens=30 时动态段还是 ${tiny.tokens}tok`)
  return `${out.chars}字 / ${out.tokens}tok / tiny=${tiny.tokens}tok / lesson=${out.step.lesson}`
})

await test('SP4', '稳定段超预算时按 5→3→2→1 削条数，仍超就硬裁不越界', () => {
  const big = {
    ...SPLIT_SOUL,
    sections: {
      身份: Array.from({ length: 8 }, (_, i) => `身份第${i + 1}条`),
      认知: Array.from({ length: 8 }, (_, i) => `认知第${i + 1}条`),
      禁令: Array.from({ length: 8 }, (_, i) => `禁令第${i + 1}条`),
      外交: [],
      反哺: [],
    },
  }
  const loose = composeSoulStable({ soul: big, router: SPLIT_ROUTER, maxTokens: 900 })
  const tight = composeSoulStable({ soul: big, router: SPLIT_ROUTER, maxTokens: 60 })
  assert.equal(loose.take, 5, '预算够时应该取满 5 条')
  assert.ok(tight.take < 5, '预算紧时没有收窄条数')
  assert.ok(tight.tokens <= 60, `稳定段 ${tight.tokens}tok 超了 60`)
  assert.ok(tight.text.includes('身份'), '收窄把身份整节丢了')
  return `take5=${loose.tokens}tok → take${tight.take}=${tight.tokens}tok`
})

await test('SP5', 'planSoulSplit：缺稳定段/压缩重载/哈希变化要发，其余只发动态段', () => {
  const cases = [
    [{}, true, 'missing'],
    [{ surfaceHasStable: true }, false, 'state-only'],
    [{ surfaceHasStable: true, reload: true }, true, 'reload'],
    [{ surfaceHasStable: true, soulHash: 'b', lastInjectedHash: 'a' }, true, 'hash'],
    [{ surfaceHasStable: true, soulHash: 'a', lastInjectedHash: 'a' }, false, 'state-only'],
  ]
  for (const [input, expectStable, expectReason] of cases) {
    const plan = planSoulSplit(input)
    assert.equal(plan.injectStable, expectStable, `injectStable 不符：${JSON.stringify(input)}`)
    assert.equal(plan.reason, expectReason, `reason 不符：${JSON.stringify(input)}`)
    assert.equal(plan.injectState, true, '动态段每轮都必须发')
  }
  return `${cases.length} 组判定一致`
})

await test('SP6', 'legacy composeSoul 逐字节不变（sha256 快照）', () => {
  const out = composeSoul({
    soul: SPLIT_SOUL,
    at: SPLIT_AT,
    timeZone: 'Asia/Shanghai',
    workspace: 'D:\\ws',
    pending: ['甲', '乙', '丙'],
    zones: [
      { zone: 'work', count: 334, tags: ['工作'] },
      { zone: 'misc', count: 23, tags: ['杂'] },
    ],
    memoryHeads: ['记忆一：先取证', '记忆二：不装'],
    router: SPLIT_ROUTER,
    inGroup: false,
    maxTokens: 1000,
  })
  const sha = createHash('sha256').update(out.text).digest('hex')
  assert.equal(sha, 'df6c216de1654f49ae066dc30b2b17fb45c016f6693bf683f9d14569a374fd03', '旧路径输出变了！')
  assert.equal(out.tokens, 217, '旧路径 token 数变了')
  return `sha=${sha.slice(0, 12)}… tokens=${out.tokens} stage=${out.stage}`
})

// SP7 是唯一一条会读本机真实文件的用例（只读、缺文件就 SKIP），因为夹具规模太小，
// 「稳定段多大」这个数字必须用真实 soul.md 说话：夹具 stable 只有 111 tok，真实是 658 tok。
//
// 基线口径（2026-11-04 伊纳给 627，我实测拆开后差额就是工具入口那一行）：
//   627 tok  人格 + 【路由】两行（不含「查：soul_recall…」）
//   658 tok  上面 + 工具入口行  ← 方案 §2.1 把「工具入口」划在稳定段，取这个做基线
//   643 tok  2026-11-21 晚：soul.md 摘掉手写口味条目（-74 tok），改由 persona 快照从记忆注入
//   717 tok  2026-11-21 起：禁令节加了一行「动受保护目录先查路径」（日记走 vault/self/<日期>.md
//            + diary-append.ps1，notes 不是日记位）。那行防的是同一个错犯了 5 次，故意付这 59 tok。
//            以后改 soul.md 导致这条红了，先判断是新增强度值不值，再改这里的上下限——不要默认放宽。
// 口径修正（2026-11-21）：原来断言 stable+state < legacy，比的是「首轮全量」，
// 可拆分的收益在稳态——首轮之后只发 state。改成两条：stable 必须仍小于 legacy
// （否则稳定段肥成 legacy 的翻版，拆分失去意义）；state 必须只占 legacy 的小头。
await test('SP7', '真实 soul.md：stable 基线 643 tok（含工具入口），stable 小于 legacy 且 state 只占小头', () => {
  const soulPath = process.env.SOULWEAVE_REAL_SOUL || ''
  const routerPath = process.env.SOULWEAVE_REAL_ROUTER || ''
  if (!existsSync(soulPath)) return `SKIP：没有真实 soul.md（${soulPath}）`
  const soul = parseSoul(readFileSync(soulPath, 'utf8'))
  const router = existsSync(routerPath) ? readRouterLines(routerPath) : []
  const at = new Date('2026-11-04T22:52:00+08:00')
  const zones = [{ zone: 'work', count: 334, tags: ['工作'] }]
  const stable = composeSoulStable({ soul, router, maxTokens: 900 })
  const state = composeSoulState({
    at, timeZone: 'Asia/Shanghai', workspace: 'D:\\ws',
    pending: ['甲', '乙', '丙'], zones, maxTokens: 120,
  })
  const legacy = composeSoul({
    soul, at, timeZone: 'Asia/Shanghai', workspace: 'D:\\ws',
    router, pending: ['甲', '乙', '丙'], zones, maxTokens: 1000,
  })
  assert.ok(stable.text.includes('查：soul_recall'), '稳定段丢了工具入口')
  assert.ok(stable.text.includes('verification.md'), '稳定段丢了安全路由')
  assert.ok(stable.tokens <= 900, `stable ${stable.tokens}tok 超 900`)
  assert.ok(stable.tokens >= 600, `stable 只有 ${stable.tokens}tok，比基线 643 掉太多，疑似丢节`)
  assert.ok(stable.tokens <= 700, `stable ${stable.tokens}tok 比基线 643 涨太多，稳定段变胖了`)
  assert.ok(
    stable.tokens < legacy.tokens,
    `稳定段 ${stable.tokens}tok 已经不小于 legacy ${legacy.tokens}tok，拆分失去意义`,
  )
  assert.ok(
    state.tokens < legacy.tokens * 0.3,
    `state ${state.tokens}tok 超过 legacy ${legacy.tokens}tok 的三成，稳态省不下来`,
  )
  return `stable ${stable.tokens}tok/${stable.text.length}字 · state ${state.tokens}tok/${state.chars}字 · legacy ${legacy.tokens}tok`
})

await test('SP8', 'shadow 三件工具：lesson 头取 importance 最高、非 rules/user 的 pinned 报红、soul 节点计数', () => {
  const dbPath = join(root, 'shadow-probe.db')
  const db = new DatabaseSync(dbPath)
  db.exec('create table lesson (id text primary key, content text, importance integer, status text, lifecycle text, updated_at text)')
  db.exec('create table fact (id text primary key, content text, lifecycle text)')
  db.exec("insert into lesson values ('l1','低重要性教训',2,'active',null,'2026-11-01')")
  db.exec("insert into lesson values ('l2','高重要性教训：先取证再下结论，后面这段填充是用来验证四十字硬截的所以故意写长一点点',3,'active',null,'2026-11-02')")
  db.exec("insert into lesson values ('l3','已归档教训',4,'active','archived','2026-11-03')")
  db.exec("insert into fact values ('f1','事实一','pinned')")
  db.close()

  const head = loadLessonHead(dbPath)
  assert.ok(head.startsWith('高重要性教训'), `lesson 头取错了：${head}`)
  assert.ok(head.length <= 40, `lesson 头 ${head.length} 字，超过 40`)
  const anomalies = detectPinnedAnomalies(dbPath)
  assert.deepEqual(anomalies, [{ table: 'fact', count: 1 }], '非 rules/user 的 pinned 没报红')

  const events = [
    { type: 'user/message', data: { message: { source: { kind: 'soul' } } } },
    { type: 'user/message', data: { message: { source: { kind: 'plugin:meow-memory' } } } },
    { type: 'user/message', data: { message: { source: { kind: 'soul' } } } },
  ]
  assert.equal(countSoulNodes(events), 2, 'soul 节点算错')
  assert.equal(countPinnedEntries(dbPath), 0, 'rules/user 里没有 pinned，不该计数')
  return `lesson=${head.length}字 · anomaly=fact:1 · nodes=2`
})

await test('SP10', 'planStateEmit：每 turn 首 step 才发，压缩/哈希变化强制补，同 turn 不重复；state 节点单独计数', () => {
  const cases = [
    [{ step: 1, turn: 5 }, true, 'turn-first'],
    [{ step: 3, turn: 5 }, false, 'skip-step'],
    [{ step: 3, turn: 5, stableDue: true }, true, 'reload'],
    [{ step: 7, turn: 5, stableDue: true }, true, 'reload'],
    [{ turn: 5, lastStateTurn: 5 }, false, 'skip-step'],
    [{ turn: 6, lastStateTurn: 5 }, true, 'turn-first'],
  ]
  for (const [input, expectEmit, expectWhy] of cases) {
    const plan = planStateEmit(input)
    assert.equal(plan.emit, expectEmit, `emit 不符：${JSON.stringify(input)}`)
    assert.equal(plan.why, expectWhy, `why 不符：${JSON.stringify(input)}`)
  }
  // state 用 'soul-state'，不能混进稳定段的 nodes 里
  const events = [
    { type: 'user/message', data: { message: { source: { kind: 'soul' } } } },
    { type: 'user/message', data: { message: { source: { kind: 'soul-state' } } } },
    { type: 'user/message', data: { message: { source: { kind: 'soul-state' } } } },
  ]
  assert.equal(countSoulNodes(events), 1, 'stable 节点数错')
  assert.equal(countSoulNodes(events, SOUL_STATE_KIND), 2, 'state 节点数错')
  return `${cases.length} 组判定一致 · nodes=1 stateNodes=2`
})

await test('SP10b', 'planStateEmit：状态正文没变就跳过 send，但每轮门 emit 照开（trigger/recall 不受影响）', () => {
  const unchanged = planStateEmit({ step: 1, turn: 5, stateHash: 'a', lastStateHash: 'a' })
  assert.equal(unchanged.emit, true, 'emit 不该被内容指纹关掉')
  assert.equal(unchanged.send, false, '正文没变却仍要发送')
  assert.equal(unchanged.sendWhy, 'unchanged')

  const first = planStateEmit({ step: 1, turn: 5, stateHash: 'a', lastStateHash: '' })
  assert.equal(first.send, true, '首次应发')
  assert.equal(first.sendWhy, 'first')

  const changed = planStateEmit({ step: 1, turn: 5, stateHash: 'b', lastStateHash: 'a' })
  assert.equal(changed.send, true, '正文变了应发')
  assert.equal(changed.sendWhy, 'changed')

  const reload = planStateEmit({ step: 3, turn: 5, stableDue: true, stateHash: 'a', lastStateHash: 'a' })
  assert.equal(reload.emit, true, '重载应开门')
  assert.equal(reload.send, true, '重载应强制补发状态')
  assert.equal(reload.sendWhy, 'reload')

  const laterStep = planStateEmit({ step: 2, turn: 5, stateHash: 'b', lastStateHash: 'a' })
  assert.equal(laterStep.emit, false, '同 turn 后续 step 不该开门')
  assert.equal(laterStep.send, false, '同 turn 后续 step 不该发状态')
  return 'unchanged/first/changed/reload/laterStep 全过'
})

await test('SP11', '真发开关：首轮发 stable(soul)+state(soul-state)，第二步不发，历史已有稳定段后不再重发', async () => {
  const logPath = join(root, 'logs/real.log')
  rmSync(logPath, { force: true })
  let pending = []
  let nowAt = new Date('2026-11-04T23:20:00+08:00')
  const handler = createPreStepHandler({
    config: normalizeConfig({ ...config, logPath, soulSplitInjection: true }),
    now: () => nowAt,
    pendingLoader: () => pending,
  })
  const sessionWith = (history) => ({ id: 'real-1', cwd: FIXTURE_WS, ownEvents: () => history })
  const kindsOf = (decision) => decision.messages
    .map((m) => m?.source?.kind)
    .filter((k) => k === 'soul' || k === 'soul-state')

  const d1 = await handler({ ...fakePayload(1), agent: { session: sessionWith([]) } }, async () => fakeDecision)
  const kinds1 = kindsOf(d1)
  assert.deepEqual(kinds1, ['soul', 'soul-state'], '首轮应发 稳定段 + 动态段')

  const history = [{ type: 'user/message', data: { message: { source: { kind: 'soul' } } } }]
  const d2 = await handler({ ...fakePayload(1), step: 2, agent: { session: sessionWith(history) } }, async () => fakeDecision)
  assert.deepEqual(kindsOf(d2), [], '第二步不该再发任何魂引')

  const d3 = await handler({ ...fakePayload(2), step: 1, agent: { session: sessionWith(history) } }, async () => fakeDecision)
  assert.deepEqual(kindsOf(d3), [], '新 turn 但状态正文没变，不该再重复发 soul-state')

  nowAt = new Date(nowAt.getTime() + 61000)
  pending = ['状态变了']
  const d4 = await handler({ ...fakePayload(3), step: 1, agent: { session: sessionWith(history) } }, async () => fakeDecision)
  assert.deepEqual(kindsOf(d4), ['soul-state'], '状态正文变了，新 turn 应恢复发动态段')

  const last = d1.messages[d1.messages.length - 1]
  assert.ok(textOfMessage(last).includes('【魂引 · 现状】'), '动态段没发')
  const stableMsg = d1.messages[d1.messages.length - 2]
  assert.ok(!textOfMessage(stableMsg).includes('【现在在哪】'), '稳定段里混进了动态内容')
  return `首轮=${kinds1.join('+')} · step2=${kindsOf(d2).length}条 · turn2未变=${kindsOf(d3).length}条 · 变了=${kindsOf(d4).join('+')}`
})

await test('SP11b', '0.15.7：状态 key 跟最终截断正文对齐；legacy 不记哈希；多会话保留且原子写；坏文件不覆盖', async () => {
  // 1) key 对齐：token 截断与 200 字截断下的隐藏尾部都不该改 key，放宽预算露出新正文则必须改
  const baseState = {
    at: SPLIT_AT,
    timeZone: 'Asia/Shanghai',
    workspace: 'D:\\ws',
    pending: ['甲', '乙'],
    zones: [{ zone: 'work', count: 334, tags: ['工作'] }],
    lessonHead: '先取证再开口',
    inGroup: false,
  }
  const longWs = 'D:\\' + 'x'.repeat(260)
  const cut1 = composeSoulState({ ...baseState, workspace: longWs, maxTokens: 40 })
  const cut2 = composeSoulState({ ...baseState, workspace: longWs, inGroup: true, maxTokens: 40 })
  assert.equal(cut1.text, cut2.text, '前提：40tok 下群聊尾巴不可见')
  assert.equal(cut1.key, cut2.key, 'token 截断后的隐藏尾部变化不该改变 key')
  const wide1 = composeSoulState({ ...baseState, workspace: longWs, maxTokens: 2000 })
  assert.notEqual(cut1.text, wide1.text, '放宽预算应露出更多正文')
  assert.notEqual(cut1.key, wide1.key, '放宽预算露出新正文后 key 必须变')

  const cap1 = composeSoulState({ ...baseState, workspace: longWs, maxTokens: 10000 })
  const cap2 = composeSoulState({ ...baseState, workspace: longWs, inGroup: true, maxTokens: 10000 })
  assert.equal(cap1.text, cap2.text, '前提：200 字上限下群聊尾巴不可见')
  assert.equal(cap1.key, cap2.key, '200 字截断后的隐藏尾部变化不该改变 key')
  const capMoved = composeSoulState({ ...baseState, workspace: 'E:\\' + 'x'.repeat(260), maxTokens: 10000 })
  assert.notEqual(cap1.key, capMoved.key, '可见工作区变化必须改变 key')

  // 2) legacy 不推进独立状态段哈希；同 session 切回 split 必须补发
  const stateDir = join(root, 'state-0157')
  rmSync(stateDir, { recursive: true, force: true })
  const logPath = join(root, 'logs/sp11b.log')
  rmSync(logPath, { force: true })
  const now = new Date('2026-11-05T10:00:00+08:00')
  const legacy = createPreStepHandler({
    config: normalizeConfig({ ...config, logPath, stateDir, soulSplitInjection: false }),
    now: () => now,
    pendingLoader: () => [],
  })
  await legacy({ ...fakePayload(1), agent: { session: { id: 'legacy-157', cwd: FIXTURE_WS } } }, async () => fakeDecision)
  const stateFile = join(stateDir, 'reload-state.json')
  const afterLegacy = JSON.parse(readFileSync(stateFile, 'utf8'))
  assert.equal(afterLegacy.sessions['legacy-157']?.lastStateHash ?? '', '', 'legacy 不该记独立状态段哈希')

  // 3) 多会话交错写回都保留，原子写无残留，切 split 后状态补发
  const split = createPreStepHandler({
    config: normalizeConfig({ ...config, logPath, stateDir, soulSplitInjection: true }),
    now: () => now,
    pendingLoader: () => [],
  })
  const a = await split({ ...fakePayload(2), agent: { session: { id: 'a-157', cwd: FIXTURE_WS } } }, async () => fakeDecision)
  const b = await split({ ...fakePayload(2), agent: { session: { id: 'b-157', cwd: FIXTURE_WS } } }, async () => fakeDecision)
  const afterSplit = JSON.parse(readFileSync(stateFile, 'utf8'))
  assert.ok(afterSplit.sessions['a-157']?.lastStateHash, 'a 会话没记账')
  assert.ok(afterSplit.sessions['b-157']?.lastStateHash, 'b 会话没记账')
  assert.ok(!readdirSync(stateDir).some((name) => name.endsWith('.tmp')), '留下临时文件')
  assert.ok(a.messages.some((m) => m?.source?.kind === 'soul-state'), '切回 split 后没补发状态')
  assert.ok(b.messages.some((m) => m?.source?.kind === 'soul-state'), 'b 首轮没发状态')

  // 4) 坏状态文件不覆盖、也不影响注入
  writeFileSync(stateFile, '{broken', 'utf8')
  const brokenBefore = readFileSync(stateFile, 'utf8')
  const c = await split({ ...fakePayload(3), agent: { session: { id: 'c-157', cwd: FIXTURE_WS } } }, async () => fakeDecision)
  assert.ok(c.messages.some((m) => m?.source?.kind === 'soul-state'), '坏状态文件不该让注入失败')
  assert.equal(readFileSync(stateFile, 'utf8'), brokenBefore, '坏文件被覆盖了')
  return 'key 对齐 / legacy 不记账 / 多会话 / 坏文件保护 全过'
})
await test('SP12', '回归：历史里堆了 200 条魂引、本进程没发过时，稳定段仍必须发', async () => {
  const logPath = join(root, 'logs/stale.log')
  rmSync(logPath, { force: true })
  const handler = createPreStepHandler({
    config: normalizeConfig({ ...config, logPath, soulSplitInjection: true }),
    now: () => new Date('2026-11-04T23:25:00+08:00'),
    pendingLoader: () => [],
  })
  const history = Array.from({ length: 200 }, () => ({
    type: 'user/message',
    data: { message: { source: { kind: 'soul' } } },
  }))
  const decision = await handler(
    { ...fakePayload(7), agent: { session: { id: 'stale-1', cwd: FIXTURE_WS, ownEvents: () => history } } },
    async () => fakeDecision,
  )
  const kinds = decision.messages
    .map((m) => m?.source?.kind)
    .filter((k) => k === 'soul' || k === 'soul-state')
  assert.deepEqual(kinds, ['soul', 'soul-state'], '历史有 200 条魂引也不能跳过本进程的首次稳定段')
  return `历史 200 条 → 仍发 ${kinds.join('+')}`
})

await test('SP13', '压缩后重载：compaction/end 清记账，下一轮必须重发稳定段', async () => {
  const logPath = join(root, 'logs/compaction.log')
  rmSync(logPath, { force: true })
  const handler = createPreStepHandler({
    config: normalizeConfig({ ...config, logPath, soulSplitInjection: true }),
    now: () => new Date('2026-11-04T23:30:00+08:00'),
    pendingLoader: () => [],
  })
  const sessionWith = (history) => ({ id: 'compact-1', cwd: FIXTURE_WS, ownEvents: () => history })
  const kindsOf = (decision) => decision.messages
    .map((m) => m?.source?.kind)
    .filter((k) => k === 'soul' || k === 'soul-state')

  const d1 = await handler({ ...fakePayload(1), agent: { session: sessionWith([]) } }, async () => fakeDecision)
  assert.deepEqual(kindsOf(d1), ['soul', 'soul-state'], '首轮应发稳定段 + 动态段')

  // 压缩成功：等价于 apply() 收到 compaction/end 后调用 resetStable。
  assert.equal(typeof handler.resetStable, 'function', 'handler 没有 resetStable')
  handler.resetStable('compact-1')

  const history = [{ type: 'user/message', data: { message: { source: { kind: 'soul' } } } }]
  const d2 = await handler({ ...fakePayload(2), agent: { session: sessionWith(history) } }, async () => fakeDecision)
  assert.deepEqual(kindsOf(d2), ['soul', 'soul-state'], '压缩后下一轮没重发稳定段')
  const stableMsg = d2.messages[d2.messages.length - 2]
  assert.ok(textOfMessage(stableMsg).includes('【魂引 · 人格】'), '重发的不是稳定段')
  return `压缩前=${kindsOf(d1).join('+')} · 压缩后=${kindsOf(d2).join('+')}`
})

await test('SP9', 'shadow 端到端：pre-step 照旧发 legacy 整块，日志里多出 mode=split-shadow 那一段', async () => {
  const logPath = join(root, 'logs/shadow.log')
  rmSync(logPath, { force: true })
  const handler = createPreStepHandler({
    config: normalizeConfig({ ...config, logPath, soulSplitInjection: false }),
    now: () => new Date('2026-11-04T23:00:00+08:00'),
    pendingLoader: () => [],
  })
  const decision = await runHandler(handler, 1)
  const soulMessage = decision.messages.find((m) => m?.source?.kind === 'soul' || m?.source?.kind === 'plugin:dsh-soul')
  assert.ok(soulMessage, 'pre-step 没发魂引消息')
  const text = textOfMessage(soulMessage)
  assert.ok(text.includes('【魂引'), '发的不是魂引整块')
  // shadow 只进日志，不进消息正文
  assert.ok(!text.includes('mode=split'), 'shadow 字段漏进魂引正文了')

  const log = readFileSync(logPath, 'utf8')
  assert.ok(log.includes('mode=split-shadow'), '日志没有 mode=split-shadow')
  assert.ok(/stableTok=\d+/.test(log), '日志没有 stableTok')
  assert.ok(/stateTok=\d+/.test(log), '日志没有 stateTok')
  assert.ok(/nodes=\d+/.test(log), '日志没有 surface 节点数')
  assert.ok(/anomaly=(none|[\w:,\-]+)/.test(log), '日志没有 anomaly 字段')
  return log.split('\n').find((line) => line.includes('mode=split-shadow'))?.slice(0, 160) ?? 'ok'
})

await test('T4', 'R2 端到端：历史已有 2 条 hit，本轮新 hit 被丢掉且日志写 pruned=', async () => {
  const logPath = join(root, 'logs/prune.log')
  rmSync(logPath, { force: true })
  const history = [
    { type: 'user/message', data: { message: snapshotMessage('hit', ['h1']) } },
    { type: 'user/message', data: { message: snapshotMessage('hit', ['h2']) } },
  ]
  const payload = {
    ...fakePayload(1),
    agent: { session: { id: 'check-session', cwd: FIXTURE_WS, ownEvents: () => history } },
  }
  const handler = createPreStepHandler({
    config: normalizeConfig({ ...config, logPath }),
    now: () => new Date('2026-10-28T08:22:00+08:00'),
    pendingLoader: () => [],
  })
  const decision = await handler(payload, async () => ({
    kind: 'enter',
    messages: [snapshotMessage('hit', ['h3']), { role: 'user', content: [{ type: 'text', text: '问题' }], source: { kind: 'user' } }],
  }))
  const line = readFileSync(logPath, 'utf8').trim().split(/\r?\n/).pop()
  assert.match(line, /pruned=hit:h3\/1/, `pruned 没写对：${line}`)
  assert.match(line, /hist=0\/0\/2/, `hist 没写对：${line}`)
  const leaked = decision.messages.filter((m) => m?.source?.kind === 'plugin:meow-memory')
  assert.equal(leaked.length, 0, `本轮 hit 没被丢：${leaked.length} 条`)
  return line.slice(line.indexOf('pruned='))
})

await test('T5', 'R1 申报（2026-10-28 新口径）：snapshot 超 fixedMaxTokens 时魂引末行报「snapshot:N · 记忆 k/t」', async () => {
  const logPath = join(root, 'logs/fixed.log')
  rmSync(logPath, { force: true })
  const big = `===== 长期记忆 =====\n${'记忆内容。'.repeat(700)}`
  const handler = createPreStepHandler({
    config: normalizeConfig({ ...config, logPath }),
    now: () => new Date('2026-10-28T08:23:00+08:00'),
    pendingLoader: () => [],
  })
  const decision = await handler(fakePayload(1), async () => ({
    kind: 'enter',
    messages: [snapshotMessage('initial', ['big'], big)],
  }))
  const soulText = decision.messages.filter((m) => m?.source?.kind === 'soul').map((m) => m.content[0].text).join('')
  // 新格式：`【预算】snapshot:3910 · 记忆 1/0`（分母 0 时只报分子）
  assert.match(soulText, /【预算】snapshot:\d+ · 记忆 \d+(\/\d+)?/, `魂引里没有新的快照申报：${soulText.slice(-120)}`)
  assert.doesNotMatch(soulText, /固定注入\s*\d+\/800/, '作废的「固定注入 N/800」又出现了')
  const line = readFileSync(logPath, 'utf8').trim().split(/\r?\n/).pop()
  assert.match(line, /fixed:\d{3,}/, `日志 fixed 不对：${line}`)
  return soulText.slice(soulText.indexOf('【预算'))
})

await test('T8', '降档必须说出来：上限 200 + 超长 soul.md → 魂引末行有「【魂引】已降档」且日志有 stage= 的 soul-warn', async () => {
  const logPath = join(root, 'logs/stage-warn.log')
  rmSync(logPath, { force: true })
  const handler = createPreStepHandler({
    config: normalizeConfig({ ...config, logPath, soulPath: soulBloated, soulMaxTokens: 200 }),
    now: () => new Date('2026-10-28T13:12:00+08:00'),
    pendingLoader: () => [],
  })
  // 用默认 fakePayload（tmpdir 派生、较长的工作区路径）：2026-11-03 就是这样把 200tok
  // 预算占满、末行申报被挤掉的，改 composition 里给申报留位后这条才算真回归。
  const decision = await handler(fakePayload(1), async () => ({ kind: 'enter', messages: [] }))
  const soulText = decision.messages.filter((m) => m?.source?.kind === 'soul').map((m) => m.content[0].text).join('')
  assert.match(soulText, /【魂引】已降档 [\w-]+/, `魂引里没有降档申报：${soulText.slice(-160)}`)
  assert.ok(estimateTokens(soulText) <= 200, `申报后超了 200：${estimateTokens(soulText)}`)
  const log = readFileSync(logPath, 'utf8')
  assert.match(log, /soul-warn/, `日志里没有 soul-warn：${log.slice(-200)}`)
  assert.match(log, /魂引降档 stage=[\w-]+ 原 \d+tok 上限 200tok/, `warn 没带原始 tok 与上限：${log.slice(-200)}`)
  return soulText.slice(soulText.indexOf('【魂引】已降档'))
})

await test('T9', '降档确实少了内容、但不砍人格核心：申报带 stage / 总条目变少 / 三节首条都在', () => {
  const soul = parseSoul(readFileSync(soulOk, 'utf8'))
  const base = { soul, at: new Date('2026-10-28T13:12:00+08:00'), workspace: FIXTURE_WS }
  const full = composeSoul({ ...base, maxTokens: HARD_SOUL_TOKENS })
  /** 条目 = 人格行的 bullet（用 · 分隔）+ 【记忆】里的 pinned/未结/入口行 + 【路由】的行。
   *  不写死「少的是哪一条」：降档策略改了也只在条目数上体现。 */
  const entries = (text) => {
    const lines = text.split('\n')
    let count = 0
    for (const line of lines) {
      if (/^(身份|认知|禁令|外交)：/.test(line)) count += line.split(' · ').length
    }
    let zone = ''
    for (const line of lines) {
      if (line === '【记忆】' || line === '【路由】') { zone = line; continue }
      if (line.startsWith('【')) { zone = ''; continue }
      if (zone === '【路由】' && line.trim() !== '') count += 1
      if (zone === '【记忆】' && /^(- |未结|查：)/.test(line)) count += 1
    }
    return count
  }
  const firstBullet = (text, label) => {
    const line = text.split('\n').find((l) => l.startsWith(`${label}：`))
    return line ? line.slice(label.length + 1).split(' · ')[0] : ''
  }
  // 从 full 的预算往下找：第一个会申报降档的预算
  let tight = null
  for (let m = full.tokens - 1; m >= 40; m -= 1) {
    const out = composeSoul({ ...base, maxTokens: m })
    if (/【魂引】已降档 [\w-]+/.test(out.text)) { tight = out; break }
  }
  assert.ok(tight, '扫完 40..full 都没有降档申报')
  assert.ok(tight.tokens <= full.tokens, `${tight.tokens} > ${full.tokens}`)
  const note = tight.text.match(/【魂引】已降档 ([\w-]+)/)
  assert.equal(note[1], tight.stage, `申报的 stage ${note[1]} 与实际档位 ${tight.stage} 不一致`)
  // D3（2026-11-04）：降档的第一级只是把【记忆】尾部入口收窄（安全网可以短，不能没有），
  // 条目数不一定立刻变少；「条目真的会降」的断言改在更深的档位上验。
  let deeper = null
  for (let m = tight.tokens - 1; m >= 40; m -= 1) {
    const out = composeSoul({ ...base, maxTokens: m })
    if (entries(out.text) < entries(full.text) && out.tokens <= m) { deeper = out; break }
  }
  assert.ok(deeper, `从 ${tight.tokens} 往下扫到 40，条目数一直没减少（full=${entries(full.text)}）`)
  for (const label of ['身份', '认知', '禁令']) {
    const head = firstBullet(full.text, label)
    assert.ok(head !== '', `full 档里没有「${label}」`)
    const line = deeper.text.split('\n').find((l) => l.startsWith(`${label}：`))
    assert.ok(line, `降档后整节「${label}」丢了`)
    assert.ok(line.includes(head.slice(0, 8)), `降档后「${label}」首条被砍：${line.slice(0, 60)}`)
  }
  return `${full.tokens}tok(${full.stage}) → ${tight.tokens}tok(${tight.stage}) → ${deeper.tokens}tok(${deeper.stage})，条目 ${entries(full.text)} → ${entries(tight.text)} → ${entries(deeper.text)}`
})

await test('T10', '任何档位三节各至少 1 条；极端装不下时申报「核心已压到极限」', () => {
  // ① 档位表本身的不变式
  for (const stage of SOUL_STAGES) {
    for (const key of ['identity', 'mind', 'boundary']) {
      assert.ok(stage.take[key] >= 1, `档位 ${stage.id} 的 ${key} = ${stage.take[key]}，违反「三节各至少 1 条」`)
    }
  }
  // ② 逐 tok 扫全预算区间，每一档渲染出来的三节都必须有内容
  const soul = parseSoul(readFileSync(soulOk, 'utf8'))
  const longWs = join(FIXTURE_WS, 'x'.repeat(160))
  const seen = new Set()
  for (let m = 40; m <= DEFAULT_SOUL_WARN_TOKENS; m += 1) {
    const out = composeSoul({ soul, at: new Date('2026-10-28T13:12:00+08:00'), workspace: longWs, maxTokens: m })
    seen.add(out.stage)
    // 物理上装不下（硬裁）时只要求申报「核心已压到极限」，不再要求三节都在
    if (out.text.includes('核心已压到极限')) continue
    for (const label of ['身份', '认知', '禁令']) {
      const line = out.text.split('\n').find((l) => l.startsWith(`${label}：`))
      assert.ok(line, `预算 ${m}（档位 ${out.stage}）缺「${label}」整节`)
      const body = line.slice(label.length + 1).split('（另有')[0].trim()
      assert.ok(body.length > 0, `预算 ${m}（档位 ${out.stage}）的「${label}」是空条`)
    }
  }
  assert.ok(seen.has('clip-core-12') || seen.has('clip-core-20'), `扫描没落到极端档：${[...seen].join(',')}`)
  // ③ 物理上装不下：硬裁时必须写明核心已压到极限，不许静默
  const huge = parseSoul([
    '## 身份', `- ${'很长的自称'.repeat(400)}`,
    '## 认知', `- ${'很长的想法'.repeat(400)}`,
    '## 禁令', `- ${'很长的红线'.repeat(400)}`,
  ].join('\n'))
  const squeezed = composeSoul({ soul: huge, at: new Date(), workspace: longWs, maxTokens: 40 })
  assert.ok(squeezed.tokens <= 40, `${squeezed.tokens} > 40`)
  assert.match(squeezed.text, /核心已压到极限/, `硬裁没有申报：${squeezed.text.slice(-80)}`)
  return `${seen.size} 个档位三节全在场；装不下时申报「核心已压到极限」`
})

await test('T11', '没有技能库的机器：soul_capabilities(source:"gamedev") 给「技能库未安装」，不抛错', async () => {
  const missing = join(root, 'no-skills')
  const cfg = normalizeConfig({ ...config, gamedevSkillsDir: missing })
  const cap = createTools(cfg, { getSessions: () => null }).find((tool) => tool.name === 'soul_capabilities')
  assert.ok(cap, 'soul_capabilities 没注册')
  const out = await cap.execute({ source: 'gamedev', query: '做游戏' })
  assert.equal(out?.ok, true, `不是 ok=true：${JSON.stringify(out).slice(0, 200)}`)
  assert.match(String(out?.text ?? ''), /技能库未安装/, `没给降级文案：${out?.text}`)
  const noQuery = await cap.execute({ source: 'gamedev' })
  assert.match(String(noQuery?.text ?? ''), /技能库未安装/, `不带 query 时没降级：${noQuery?.text}`)
  return String(out.text).split('\n')[0].slice(0, 50)
})

await test('T7', '三节超 3 条不再静默：soul.md 某节 4 条时 soul.log 出现 soul-warn 且点名第 4 条起被丢弃', async () => {
  const logPath = join(root, 'logs/section-warn.log')
  rmSync(logPath, { force: true })
  const warnSoul = write(
    'soul/warn-soul.md',
    [
      '## 身份',
      '- 第一条',
      '- 第二条',
      '- 第三条',
      '## 认知',
      '- 想法一',
      '## 禁令',
      '- 红线一',
      '- 红线二',
      '- 红线三',
      '- 红线四（应被丢弃）这段写长一点，确保指针里只出现标题前缀而正文不进来',
      '',
    ].join('\n'),
  )
  const handler = createPreStepHandler({
    config: normalizeConfig({ ...config, logPath, soulPath: warnSoul }),
    now: () => new Date('2026-10-28T13:10:00+08:00'),
    pendingLoader: () => [],
  })
  const decision = await handler(fakePayload(1), async () => ({ kind: 'enter', messages: [] }))
  const soulText = decision.messages.filter((m) => m?.source?.kind === 'soul').map((m) => m.content[0].text).join('')
  // 2026-11-03：第 4 条起不再静默丢弃——正文不注入，但标题以「另有 N 条」指针出现。
  assert.ok(!soulText.includes('这段写长一点'), '第 4 条正文不该进魂引')
  assert.ok(soulText.includes('另有 1 条') && soulText.includes('红线四'), '第 4 条应以指针标题出现')
  const log = readFileSync(logPath, 'utf8')
  assert.match(log, /soul-warn/, `日志里没有 soul-warn：${log.slice(-200)}`)
  assert.match(
    log,
    /dsh-soul: soul\.md「禁令」有 4 条，只注入前 3 条（第 4 条起被丢弃）/,
    `warn 文案不对：${log.slice(-200)}`,
  )
  // 「身份」3 条不该产生 warn（上限内）
  assert.doesNotMatch(log, /「身份」有/, '未超限的节不该报 warn')
  return `warn 1 行、文案与条数正确；被丢弃的第 4 条没进魂引`
})

await test('T6', 'R5 周检：探针词从 keywords 取、只读库、state 落盘、连续两期不达标才告警', () => {
  const probes = pickProbeWords(memoryDbPath, 5, 1)
  assert.ok(probes.length > 0, '靶子库里没抽到探针条')
  for (const probe of probes) assert.ok(probe.words.every((w) => !w.includes('。')), `探针词像正文切片：${probe.words}`)
  const run = runProbes({ memoryDbPath }, probes)
  assert.equal(run.total, probes.length)
  assert.ok(run.passed >= 1, `一条都查不回：${JSON.stringify(run.results)}`)

  const stateDir = join(root, 'state-probe')
  const cfg = normalizeConfig({ ...config, stateDir, probeIntervalDays: 7 })
  const first = maybeRunProbe(cfg, new Date('2026-10-28T08:25:00+08:00'), false)
  assert.match(first.line, /^probe=main \d+\/\d+/, `主探针没跑：${first.line}`)
  assert.ok(existsSync(join(stateDir, 'probe-state.json')), 'state 没落盘')
  const second = maybeRunProbe(cfg, new Date('2026-10-28T08:26:00+08:00'), false)
  assert.equal(second.line, '', '7 天内不该重跑主探针')
  const quick = maybeRunProbe(cfg, new Date('2026-10-28T08:27:00+08:00'), true)
  assert.match(quick.line, /^probe=quick /, `dream 后没跑快检：${quick.line}`)
  const stored = readProbeState(stateDir)
  assert.ok(stored.lastMainAt > 0 && stored.lastQuickAt > 0, `state 不全：${JSON.stringify(stored)}`)
  return `${first.line.split(' ')[0]} / ${quick.line.split(' ')[0]} / streak=${stored.badStreak ?? 0}`
})

await test('O3', 'T1 真机观测：本机 profile 的 injectBudgetChars 能被 soul_tier 读到并标出来源（读不到也要标兜底）', () => {
  const cfg = normalizeConfig({
    soulPath: join(root, 'soul-o3.md'),
    memoryDbPath: tierDbPath,
    stateDir: join(root, 'state-o3'),
    logPath: join(root, 'logs/o3.log'),
  })
  assert.ok(cfg.tierBudgetNote, '没写预算来源')
  if (cfg.tierBudgetSource === 'meow') {
    assert.ok(cfg.tierBudgetChars > 0, `字数没解析出来：${cfg.tierBudgetChars}`)
    assert.equal(cfg.tierBudgetTokens, budgetTokensOfChars(cfg.tierBudgetChars), 'tok 与字两条口径不一致')
    assert.match(cfg.tierBudgetNote, /meow injectBudgetChars: \d+/, `来源文案不对：${cfg.tierBudgetNote}`)
  }
  return `source=${cfg.tierBudgetSource} ${cfg.tierBudgetTokens} tok（${cfg.tierBudgetChars} 字）pin=${cfg.tierPins.length}`
})

// ---------------------------------------------------------------------------
// 九期：gamedev 技能库接入能力层（source:'gamedev'）
// 全部自建靶子：一次性假技能库（4 条）+ 一次性插件目录/代理库，不碰真库（真库另有 C15 只读冒烟）。
// ---------------------------------------------------------------------------

const here = dirname(fileURLToPath(import.meta.url))
const skillRoot = join(root, 'gamedev-skills')
const skillIndex = join(skillRoot, 'INDEX.json')
const skillEntries = [
  {
    name: 'save-systems', group: 'disciplines',
    desc: 'Design save/load for game state — choosing what to serialize,\nfile formats and migration',
    path: join(skillRoot, 'disciplines/save-systems/SKILL.md'),
  },
  {
    name: 'rpg', group: 'genres',
    desc: 'Build an RPG: stats and leveling, quests, branching dialogue, save/load',
    path: join(skillRoot, 'genres/rpg/SKILL.md'),
  },
  {
    name: 'ai-behavior-trees-utility-ai', group: 'disciplines',
    desc: 'Build a production behavior-tree runtime (Blackboard, action/condition leaves, enemy AI)',
    path: join(skillRoot, 'disciplines/ai-behavior-trees-utility-ai/SKILL.md'),
  },
  {
    name: 'unreal-behavior-trees', group: 'unreal',
    desc: 'Build NPC AI in Unreal Engine 5 with Behavior Trees and Blackboards',
    path: join(skillRoot, 'unreal/unreal-behavior-trees/SKILL.md'),
  },
]
function writeSkillIndex() {
  mkdirSync(skillRoot, { recursive: true })
  writeFileSync(skillIndex, JSON.stringify(skillEntries, null, 1), 'utf8')
  mkdirSync(join(skillRoot, 'disciplines/save-systems'), { recursive: true })
  // 正文故意放一份，证明「只给路径不读正文」不是嘴上说说。
  writeFileSync(join(skillRoot, 'disciplines/save-systems/SKILL.md'), '# save-systems\n\n## 正文\n大量不该进上下文的细节\n', 'utf8')
}
writeSkillIndex()

const skillConfig = normalizeConfig({
  ...config,
  gamedevSkillsDir: skillRoot,
  capabilitiesPath: join(root, 'notes/cap-gamedev.md'),
  biliDbPath: capBili,
  pluginRoots: [capPlugins],
  stateDir: join(root, 'state-gamedev'),
  logPath: join(root, 'logs/gamedev.log'),
})
const skillCaps = createCapabilities({ config: skillConfig })
const skillTools = createTools(skillConfig)
const capTool = skillTools.find((tool) => tool.name === 'soul_capabilities')
// §2「真调 execute」，不许只测内部函数（三期那条假绿的教训）。
const capExec = (args) => capTool.execute(args)

await test('C9', "source:'gamedev' + 「存档」→ 第一条是 save-systems，只给名字/一句话/路径", async () => {
  const out = await capExec({ query: '存档', source: 'gamedev' })
  assert.equal(out.ok, true, '返回不 ok')
  const lines = out.text.split('\n')
  assert.match(lines[0], /^【soul_capabilities · gamedev】存档$/, `首行不对：${lines[0]}`)
  assert.match(lines[1], /^== save-systems  \[disciplines\]  score=7$/, `第一条不对：${lines[1]}`)
  assert.equal(lines[2], 'Design save/load for game state — choosing what to serialize, file formats and migration', `一句话没压成单行：${lines[2]}`)
  assert.equal(lines[3], join(skillRoot, 'disciplines/save-systems/SKILL.md'), `路径不对：${lines[3]}`)
  assert.doesNotMatch(out.text, /不该进上下文的细节/, '把正文读进来了')
  return `rows=${out.rows} ${lines[1]}`
})

await test('C10', "source:'gamedev' + 「敌人 行为树」→ 返回里含 ai-behavior-trees-utility-ai", async () => {
  const out = await capExec({ query: '敌人 行为树', source: 'gamedev' })
  // 假库里这条的 desc 与真库不同，所以只钉名字与前三行形态，分数只要 >0。
  assert.match(out.text, /== ai-behavior-trees-utility-ai  \[disciplines\]  score=\d+/, `没给行为树：${out.text}`)
  const first = out.text.split('\n')[1]
  assert.match(first, /^== ai-behavior-trees-utility-ai/, `行为树该排第一：${first}`)
  return first
})

await test('C11', '乱码 / 停用词查询 → 明说「无相关技能」，不抛错、不静默空', async () => {
  for (const query of ['¿¿zzz 乱码', 'the and of', 'qqq']) {
    const out = await capExec({ query, source: 'gamedev' })
    assert.equal(out.ok, true, `${query} 抛错了`)
    assert.match(out.text, /无相关技能/, `${query} 没说无相关技能：${out.text}`)
    assert.equal(out.rows, 0, `${query} rows 不是 0`)
  }
  const empty = await capExec({ query: '   ', source: 'gamedev' })
  assert.match(empty.text, /无相关技能/, `空 query 没降级：${empty.text}`)
  return '3 条乱码 + 1 条空 query 都降级'
})

await test('C12', 'INDEX.json 改名（=没装库）→ 输出「技能库未安装：<目录>」，不抛错', async () => {
  const backup = `${skillIndex}.bak`
  renameSync(skillIndex, backup)
  try {
    const out = await capExec({ query: '存档', source: 'gamedev' })
    assert.equal(out.ok, true, '没装库时抛错了')
    assert.equal(out.text, `技能库未安装：${skillRoot}`, `文案不对：${out.text}`)
    assert.equal(out.rows, 0)
    // 再证一条：目录在但 JSON 坏 → 也降级，不抛
    writeFileSync(skillIndex, '{ 坏掉的 json', 'utf8')
    const broken = await capExec({ query: '存档', source: 'gamedev' })
    assert.equal(broken.ok, true, 'JSON 坏了抛错')
    assert.match(broken.text, /技能库未安装：/, `坏 JSON 文案不对：${broken.text}`)
  } finally {
    if (existsSync(skillIndex)) rmSync(skillIndex, { force: true })
    renameSync(backup, skillIndex)
  }
  return '缺 INDEX.json / JSON 坏，两种都降级'
})

await test('C13', '缺省 source（含显式 dsh）输出与改动前逐字一致——真调 execute 比 golden', async () => {
  const golden = JSON.parse(readFileSync(join(here, 'gamedev-golden.json'), 'utf8'))
  // 重建与抓 golden 时完全相同的靶子（3 个插件 × 8 个工具名 + 同一份代理库）
  const base = join(root, 'g13')
  const gPlugins = join(base, 'plugins')
  for (const [plugin, prefix] of [['dsh-alpha', 'alpha'], ['dsh-beta', 'beta'], ['dsh-gamma', 'gamma']]) {
    const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((l) => `${prefix}_${l}`)
    mkdirSync(join(gPlugins, plugin), { recursive: true })
    writeFileSync(join(gPlugins, plugin, 'index.js'), names.map((t) => `  ctx.tools.register({ name: '${t}' })\n`).join(''), 'utf8')
  }
  const gBili = join(base, 'capbili', 'index.db')
  {
    mkdirSync(dirname(gBili), { recursive: true })
    const db = new DatabaseSync(gBili)
    db.exec('create table sessions (session_id text primary key, created_at integer)')
    db.exec('create table content (hash text primary key, byte_len integer, refcount integer, algo text, bytes blob)')
    db.exec('create table messages (session_id text, seq integer, msg_id text, ref text, role text, kind text, content_hash text)')
    db.prepare('insert into sessions (session_id, created_at) values (?, ?)').run('s1', Math.floor(Date.now() / 1000))
    let seq = 0
    for (const [tool, times] of [['alpha_a', 25], ['alpha_b', 12], ['alpha_c', 3], ['alpha_d', 1]]) {
      for (let index = 0; index < times; index += 1) {
        seq += 1
        const hash = `h${seq}`
        const text = JSON.stringify({ role: 'assistant', contentType: 'tool-call', toolName: tool })
        db.prepare('insert into content (hash, byte_len, refcount, algo, bytes) values (?,?,?,?,?)').run(hash, Buffer.byteLength(text), 1, 'none', Buffer.from(text, 'utf8'))
        db.prepare('insert into messages (session_id, seq, msg_id, ref, role, kind, content_hash) values (?,?,?,?,?,?,?)').run('s1', seq, `m${seq}`, `r${seq}`, 'assistant', 'text', hash)
      }
    }
    db.close()
  }
  const gConfig = normalizeConfig({
    capabilitiesPath: join(base, 'notes/capabilities.md'),
    biliDbPath: gBili,
    pluginRoots: [gPlugins],
    stateDir: join(base, 'state'),
    logPath: join(base, 'logs/cap.log'),
  })
  const gCaps = createCapabilities({ config: gConfig })
  const gExec = (args) => createTools(gConfig).find((tool) => tool.name === 'soul_capabilities').execute(args)

  const cases = [
    ['dsh:记忆检索', async () => (await gExec({ query: '记忆检索', limit: 3 })).text],
    ['dsh:封存 归档', async () => (await gExec({ query: '封存 归档' })).text],
    ['dsh:无query', async () => {
      rememberUserTexts(['zzz', 'qwerty 没有关键词'])
      return (await gExec({})).text
    }],
  ]
  for (const [key, get] of cases) {
    const was = golden[key]
    assert.ok(was, `golden 里没有 ${key}`)
    assert.equal(await get(), was.text, `${key} 的文本变了（缺省 source 必须完全不变）`)
  }
  // 显式 source:'dsh' 与缺省也必须一致
  rememberUserTexts(['zzz', 'qwerty 没有关键词'])
  assert.equal((await gExec({ query: '记忆检索', limit: 3, source: 'dsh' })).text, golden['dsh:记忆检索'].text, "source:'dsh' 与缺省不一致")
  // rows（工具数）也不能变
  assert.equal(gCaps({ query: '记忆检索', limit: 3 }).rows, golden['dsh:记忆检索'].rows, 'rows 变了')
  return `3 条 golden 逐字一致，rows=${golden['dsh:记忆检索'].rows}；显式 dsh 一致`
})

await test('C14', '中文词表与停用词跟 find.mjs 不漂（技能库在就逐字比）', () => {
  const realFind = join(normalizeConfig({}).gamedevSkillsDir, 'find.mjs')
  if (!existsSync(realFind)) return '跳过：本机没装技能库 find.mjs'
  const src = readFileSync(realFind, 'utf8')
  const zhStart = src.indexOf('const ZH = {') + 'const ZH = '.length
  const zhEnd = src.indexOf('\n}', zhStart)
  assert.ok(zhStart > 0 && zhEnd > zhStart, 'find.mjs 里找不到 ZH 表')
  const zh = new Function(`return ${src.slice(zhStart, zhEnd + 2)}`)()
  assert.deepEqual(Object.keys(GAMEDEV_ZH).sort(), Object.keys(zh).sort(), 'ZH 词条集合漂了')
  for (const key of Object.keys(zh)) assert.deepEqual(GAMEDEV_ZH[key], zh[key], `ZH["${key}"] 与 find.mjs 不一致`)
  const stopStart = src.indexOf('const STOP = new Set([') + 'const STOP = new Set('.length
  const stopEnd = src.indexOf('])', stopStart)
  assert.ok(stopStart > 0 && stopEnd > stopStart, 'find.mjs 里找不到 STOP 表')
  const stop = new Function(`return ${src.slice(stopStart, stopEnd + 1)}`)()
  assert.deepEqual([...GAMEDEV_STOP].sort(), [...stop].sort(), 'STOP 表漂了')
  return `ZH ${Object.keys(zh).length} 条 / STOP ${[...stop].length} 词，逐字一致`
})

await test('C15', '真库只读冒烟：本机技能库在 → 「存档」第一条 save-systems（路径为真 INDEX.json）', async () => {
  const realDir = normalizeConfig({}).gamedevSkillsDir
  if (!existsSync(join(realDir, 'INDEX.json'))) return `跳过：${realDir} 里没有 INDEX.json`
  const realConfig = normalizeConfig({ ...config, gamedevSkillsDir: realDir, capabilitiesPath: join(root, 'notes/cap-real.md') })
  const out = await createTools(realConfig).find((tool) => tool.name === 'soul_capabilities').execute({ query: '存档', source: 'gamedev', limit: 3 })
  const first = out.text.split('\n')[1]
  assert.match(first, /^== save-systems/, `真库第一条不是 save-systems：${first}`)
  assert.match(out.text, /skills[\\/]gamedev[\\/]disciplines[\\/]save-systems[\\/]SKILL\.md/, '真库路径不对')
  return `${realDir} → ${first}`
})

// ---------------------------------------------------------------------------
// 开源化（2026-11-03）：后端切换 / 四源注册 / 路径配置化
// 说明：spec 的 O3 与已有 O3（八期真机预算）撞号，这里记作 O3b，REPORT 里有对照表。
// ---------------------------------------------------------------------------

await test('O3b', "spec O3：memoryBackend:'none' 时 soul_recall 不抛错、记忆源返回空", async () => {
  const recall = createRecall({ ...config, memoryBackend: 'none' })
  const out = await recall({ query: '封存 manifest', limit: 3 })
  assert.equal(out.ok, true, 'none 后端不该抛错')
  assert.equal(out.sources.memory, 0, 'none 后端记忆命中应为 0')
  return `memory=${out.sources.memory} active=${out.active.join(',')}`
})

await test('O4', 'spec O4：builtin 在临时目录自动建库，能写入并读回一条记忆', () => {
  const dbPath = join(root, 'builtin', 'soul-memory.db')
  const put = putMemory(dbPath, { id: 'b1', content: '魂引测试条目：预算按条目自身大小算', keywords: ['魂引', '预算'], importance: 3, level: 'rules' })
  assert.equal(put.ok, true, `写入失败：${put.error}`)
  assert.ok(existsSync(dbPath), '没有自动建库')
  const backend = createMemoryBackend({ ...config, memoryBackend: 'builtin', memoryDbPath: dbPath })
  assert.equal(backend.id, 'builtin')
  const found = backend.search('魂引 预算', 3)
  assert.equal(found.entries.length, 1, `读回失败：${JSON.stringify(found)}`)
  assert.deepEqual(backend.listHeads(3), ['魂引测试条目：预算按条目自身大小算'], '「我记得」摘头不对')
  assert.equal(backend.countResident(), 1, '常驻条数口径不对')
  return `entries=${found.entries.length} loc=${found.entries[0].loc} heads/listTier/countResident 均通`
})

await test('O5', 'spec O5：未配置 sealedSegmentsModule / soulIndexDir 时只剩 memory / notes / 原文句，sources 如实列出', async () => {
  const bare = normalizeConfig({
    soulPath: soulOk,
    notesDir,
    memoryDbPath,
    stateDir: join(root, 'state-o5'),
    logPath: join(root, 'logs/o5.log'),
  })
  assert.equal(bare.sealedModule, '', 'sealed 源默认应关闭')
  assert.equal(bare.soulIndexDir, '', 'index 源默认应关闭')
  const out = await createRecall(bare)({ query: '封存 manifest', limit: 3 })
  assert.deepEqual(out.active, ['sent', 'memory', 'notes', 'scenes'], `启用源不对：${out.active.join(',')}`)
  assert.equal(out.sources.archive, 0)
  assert.equal(out.sources.index, 0)
  assert.match(out.text, /② 封存段（0 条） · 未配置（跳过）/, '封存源没如实写「未配置」')
  return `active=${out.active.join(',')} archive=${out.sources.archive} index=${out.sources.index}`
})

await test('O6', 'spec O6：soulPath 指向临时文件时，readSoul + composeSoul 能读到并生成魂引', () => {
  const tmp = join(root, 'o6-soul.md')
  writeFileSync(tmp, '# T\n\n## 身份\n- 开源化测试人格\n\n## 认知\n- 先取证\n', 'utf8')
  const cfg = normalizeConfig({ soulPath: tmp, stateDir: join(root, 'state-o6') })
  assert.equal(cfg.soulPath, tmp)
  const soul = readSoul(cfg.soulPath)
  assert.ok(soul, 'readSoul 读不到临时 soul.md')
  const out = composeSoul({ soul, at: new Date('2026-11-03T20:00:00+08:00'), workspace: 'tmp', maxTokens: 300 })
  assert.match(out.text, /身份/, '魂引里没有「身份」')
  assert.match(out.text, /开源化测试人格/, '魂引没读到临时文件内容')
  return `tokens=${out.tokens} 首节来自 ${tmp}`
})

// ---------------------------------------------------------------------------
// 待办 A（2026-11-03）：分区索引与标签
// ---------------------------------------------------------------------------

const zoneRoot = join(root, 'zones')
function writeZoneFile(name, entries) {
  mkdirSync(join(zoneRoot, 'memory'), { recursive: true })
  const body = entries.map((entry) => `## ${entry.title}\n\ntags: ${(entry.tags ?? []).join(', ')}\n\n${entry.body}\n`).join('\n')
  writeFileSync(join(zoneRoot, 'memory', `${name}.md`), body, 'utf8')
}
writeZoneFile('work', [
  { title: '部署流程', tags: ['工作', '规则'], body: '插件部署后要重启一次。' },
  { title: '工具选型', tags: ['工作', '事实'], body: '记忆写进库，正文别进魂引。' },
])
writeZoneFile('intimacy', [{ title: '放置偏好', tags: ['亲密', '偏好'], body: '分区正文绝不能进魂引 ZONEBODY。' }])
writeZoneFile('relations', [{ title: '关系层入口', tags: ['日常', '事实'], body: '关系层按文件名倒序取最新。' }])
writeZoneFile('rules', [{ title: '不写未验证', tags: ['工作', '规则'], body: '未验证不许写成已修复。' }])
writeZoneFile('misc', [{ title: '映射不确定的', tags: ['日常', '事实'], body: '映射不确定的统一进 misc。' }])
const zoneMapSample = scanZones(join(zoneRoot, 'memory'))
writeZoneIndex(join(zoneRoot, 'index.jsonl'), buildZoneIndex(zoneMapSample))

await test('O13', '分区索引只有区级行，总行数 ≤ 10', () => {
  const lines = readFileSync(join(zoneRoot, 'index.jsonl'), 'utf8').split(/\r?\n/).filter(Boolean)
  assert.ok(lines.length <= 10, `索引 ${lines.length} 行，超了 10`)
  const zones = new Set()
  for (const line of lines) {
    const row = JSON.parse(line)
    assert.ok(ZONES[row.zone], `未知分区：${row.zone}`)
    assert.equal(typeof row.count, 'number', 'count 必须是数字')
    zones.add(row.zone)
  }
  assert.equal(zones.size, lines.length, '同一区出现了多行（一条记忆一行就错了）')
  return `${lines.length} 行 / ${lines.length} 区`
})

await test('O14', '魂引 full 与 reload 档都只出现一行【分区】，不出现任何区正文', () => {
  const soul = parseSoul('# T\n\n## 身份\n- a\n\n## 认知\n- b\n')
  const zones = buildZoneIndex(scanZones(join(zoneRoot, 'memory')))
  for (const reload of [false, true]) {
    const out = composeSoul({ soul, at: new Date('2026-11-03T20:00:00+08:00'), workspace: 'tmp', maxTokens: 900, zones, reload })
    const hits = out.text.match(/【分区】/g) ?? []
    assert.equal(hits.length, 1, `reload=${reload} 时【分区】出现 ${hits.length} 次`)
    assert.ok(!out.text.includes('ZONEBODY'), '区正文漏进魂引了')
    assert.ok(!out.text.includes('部署流程'), '区条目标题漏进魂引了')
  }
  return 'full/reload 各一行【分区】，无正文'
})

await test('O15', 'soul_recall({zone, tags}) 先过滤再打分，返回项带 zone 与 tags', async () => {
  const cfg = normalizeConfig({
    soulPath: join(zoneRoot, 'soul.md'),
    memoryDbPath,
    stateDir: join(root, 'state-o15'),
    memoryRoot: join(zoneRoot, 'memory'),
    zoneIndexPath: join(zoneRoot, 'index.jsonl'),
    logPath: join(root, 'logs/o15.log'),
  })
  const recall = createRecall(cfg)
  const out = await recall({ query: '部署', zone: 'work', tags: ['工作'], limit: 3 })
  assert.equal(out.active[0], 'zone', '没有走分区检索')
  assert.ok(out.hits.length >= 1, `分区过滤没命中：${out.text}`)
  for (const hit of out.hits) {
    assert.equal(hit.zone, 'work', 'zone 过滤失效（混进了别的区）')
    assert.ok(hit.tags.includes('工作'), `tags 过滤失效：${JSON.stringify(hit.tags)}`)
  }
  const intimacyOnly = await recall({ query: '分区', zone: 'intimacy', tags: ['亲密'], limit: 3 })
  assert.ok(intimacyOnly.hits.every((hit) => hit.zone === 'intimacy'), 'intimacy 过滤失效')
  assert.ok(intimacyOnly.text.includes('[亲密,偏好]'), '返回项没带 tags')
  return `work=${out.hits.length} intimacy=${intimacyOnly.hits.length}`
})

await test('O16', '往 work.md 追加 20 条后，魂引长度变化 ≤ 20 字（只许计数变）', () => {
  const soul = parseSoul('# T\n\n## 身份\n- a\n')
  const before = composeSoul({ soul, at: new Date('2026-11-03T20:00:00+08:00'), workspace: 'tmp', maxTokens: 900, zones: buildZoneIndex(scanZones(join(zoneRoot, 'memory'))) })
  const extra = Array.from({ length: 20 }, (_, index) => `## 追加条目 ${index + 1}\n\ntags: 工作, 事实\n\n第 ${index + 1} 条长正文，不许进魂引。\n`).join('\n')
  appendFileSync(join(zoneRoot, 'memory', 'work.md'), `\n${extra}`, 'utf8')
  const after = composeSoul({ soul, at: new Date('2026-11-03T20:00:00+08:00'), workspace: 'tmp', maxTokens: 900, zones: buildZoneIndex(scanZones(join(zoneRoot, 'memory'))) })
  const delta = after.text.length - before.text.length
  assert.ok(Math.abs(delta) <= 20, `魂引长度变化 ${delta} 字（>20）`)
  assert.match(after.text, /work 22/, `计数没跟上：${(after.text.match(/【分区】[^\n]*/) ?? [''])[0]}`)
  return `before=${before.text.length} after=${after.text.length} delta=${delta}`
})

// ---------------------------------------------------------------------------
// v0.1.2 P0：soul_lint（只读查双写）
// ---------------------------------------------------------------------------

function writeLintDb(dbPath, rows) {
  mkdirSync(dirname(dbPath), { recursive: true })
  const db = new DatabaseSync(dbPath)
  db.exec('CREATE TABLE fact (id TEXT PRIMARY KEY, title TEXT, content TEXT, status TEXT)')
  const insert = db.prepare('INSERT INTO fact (id, title, content, status) VALUES (?, ?, ?, ?)')
  for (const row of rows) insert.run(row.id, row.title, row.content, row.status ?? 'active')
  db.close()
  return dbPath
}

const lintRoot = join(root, 'lint')
function writeLintZone(body) {
  mkdirSync(join(lintRoot, 'memory'), { recursive: true })
  writeFileSync(join(lintRoot, 'memory', 'work.md'), `## 部署顺序\n\ntags: 工作, 规则\n\n${body}\n`, 'utf8')
}

await test('V1', 'P0 R2-a：memory/*.md 与 memory.db 各有一条近似条目时，soul_lint 报出跨库可疑对', () => {
  writeLintZone('先装依赖再重启，最后才验证端口是否通。')
  const dbPath = writeLintDb(join(lintRoot, 'hit.db'), [
    { id: 'f1', title: '部署顺序', content: '先装依赖再重启，最后才验证端口。' },
  ])
  const report = lint({ memoryRoot: join(lintRoot, 'memory'), memoryDbPath: dbPath })
  assert.equal(report.pairs.length, 1, `可疑对数应为 1，实际 ${report.pairs.length}`)
  const pair = report.pairs[0]
  assert.ok(pair.score >= 0.8, `相似度 ${pair.score} 没过阈值`)
  assert.notEqual(pair.a.source, pair.b.source, `不是跨库对：${pair.a.source}/${pair.b.source}`)
  assert.match(pair.b.where, /^db:fact:f1$/, `B 侧定位不对：${pair.b.where}`)
  return `pairs=${report.pairs.length} score=${pair.score.toFixed(3)} ${pair.a.where} ↔ ${pair.b.where}`
})

await test('V2', 'P0 R2-b：两条内容不相似时 soul_lint 不误报', () => {
  writeLintZone('先装依赖再重启，最后才验证端口是否通。')
  const dbPath = writeLintDb(join(lintRoot, 'miss.db'), [
    { id: 'f2', title: '被放置', content: '长时间等待时注意力反而全在对方身上。' },
  ])
  const report = lint({ memoryRoot: join(lintRoot, 'memory'), memoryDbPath: dbPath })
  assert.equal(report.pairs.length, 0, `误报 ${report.pairs.length} 对：${JSON.stringify(report.pairs.map((p) => p.score))}`)
  assert.equal(report.zoneCount, 1, 'md 条目数不对')
  assert.equal(report.dbCount, 1, 'db 条目数不对')
  return `pairs=0 条目 md=${report.zoneCount} db=${report.dbCount}`
})

await test('V3', 'P0：soul_lint 的 Jaccard 口径可复算（逐字相同=1，标点差异不影响），短条目不参与比对', () => {
  const a = bigramsOf('部署顺序', '先装依赖再重启')
  const b = bigramsOf('部署顺序', '先装依赖，再重启！')
  assert.equal(jaccardOf(a, b), 1, '只差标点时相似度应为 1')
  assert.equal(jaccardOf(bigramsOf('A', '完全不同的内容'), a) < 0.3, true, '无关条目相似度不该高')
  const short = withTokens([{ title: '部署', body: '重启' }, { title: '部署', body: '重启' }])
  assert.equal(findDuplicatePairs(short).length, 0, '短条目不该进候选（会刷屏）')
  return `jaccard(仅标点差)=1 短条目对数=0`
})

// ---------------------------------------------------------------------------
// v0.1.2 P1：extraSoulPaths 多文件常驻
// ---------------------------------------------------------------------------

const extraRoot = join(root, 'extra')
mkdirSync(extraRoot, { recursive: true })
const extraMain = write('extra/main.md', '# T\n\n## 身份\n- 主文件身份\n\n## 认知\n- 主机认知\n')
const extraOne = write('extra/one.md', '## 认知\n- 扩展一认知\n')
const extraTwo = write('extra/two.md', '## 认知\n- 扩展二认知\n')

await test('X1', 'P1 R3：extraSoulPaths 按数组顺序拼进同一节，主文件在前', () => {
  const sources = readSoulSources([extraMain, extraOne, extraTwo])
  assert.deepEqual(sources.missing, [], `不该有缺失：${sources.missing.join(',')}`)
  assert.deepEqual(sources.soul.sections['认知'], ['主机认知', '扩展一认知', '扩展二认知'], '三份文件的认知条目顺序不对')
  const out = composeSoul({ soul: sources.soul, at: new Date('2026-11-03T20:00:00+08:00'), workspace: 'tmp', maxTokens: 900 })
  assert.ok(out.text.indexOf('扩展一认知') < out.text.indexOf('扩展二认知'), '魂引里没有按顺序出现')
  return `认知=${sources.soul.sections['认知'].join('|')}`
})

await test('X2', 'P1 R4：extraSoulPaths 里缺一个文件时不报错，另一个照常注入且日志有 soul-warn', async () => {
  const missing = join(extraRoot, '缺失.md')
  const logPath = join(extraRoot, 'extra.log')
  rmSync(logPath, { force: true })
  const config = normalizeConfig({
    soulPath: extraMain,
    extraSoulPaths: [extraOne, missing, extraTwo],
    stateDir: join(extraRoot, 'state'),
    logPath,
    memoryRoot: join(extraRoot, 'nope-memory'),
    memoryBackend: 'none',
    notesDir: join(extraRoot, 'nope-notes'),
  })
  assert.deepEqual([...config.extraSoulPaths], [extraOne, missing, extraTwo], '配置里的 extraSoulPaths 没保留顺序')
  const handler = createPreStepHandler({ config, now: () => new Date('2026-11-03T20:00:00+08:00'), pendingLoader: () => [] })
  const decision = await handler(fakePayload(1), async () => ({ kind: 'enter', messages: [] }))
  const soulText = decision.messages.filter((message) => message?.source?.kind === 'soul').map((message) => message.content[0].text).join('')
  assert.ok(soulText.includes('扩展一认知'), '缺失文件前面的那一份没进魂引')
  assert.ok(soulText.includes('扩展二认知'), '缺失文件后面的那一份没进魂引')
  const log = readFileSync(logPath, 'utf8')
  assert.match(log, /soul-warn/, '日志里没有 soul-warn')
  assert.ok(log.includes('缺失.md'), `warn 没点缺失文件名：${log.slice(-300)}`)
  return `missing=${basename(missing)} 其余两份照常注入，日志有 soul-warn`
})

await test('X3', 'P1 R5：不配置 extraSoulPaths 时渲染结果与 v0.1.1 的单文件路径逐字节一致', () => {
  const config = normalizeConfig({ soulPath: extraMain, stateDir: join(extraRoot, 'state-x3'), memoryBackend: 'none' })
  assert.equal(config.extraSoulPaths.length, 0, '不配置时 extraSoulPaths 必须是空数组')
  const legacy = readSoul(extraMain)
  const viaSources = readSoulSources([extraMain]).soul
  const at = new Date('2026-11-03T20:00:00+08:00')
  const legacyText = composeSoul({ soul: legacy, at, workspace: 'tmp', maxTokens: 900 }).text
  const newText = composeSoul({ soul: viaSources, at, workspace: 'tmp', maxTokens: 900 }).text
  const sha = (text) => createHash('sha256').update(text, 'utf8').digest('hex')
  assert.equal(sha(newText), sha(legacyText), '单文件路径的渲染结果变了')
  assert.equal(viaSources.sha256, legacy.sha256, '成对的 sha256 不一致')
  return `sha256=${sha(newText).slice(0, 16)}… 两路一致`
})

// ---------------------------------------------------------------------------
// 交办单 A3（2026-11-04）：原文库增量触发
// ---------------------------------------------------------------------------

await test('Y1', 'A3：turn/end 拉起原文库增量，60 秒内不重复，其它事件不触发，脚本缺失不报错', () => {
  const dir = join(root, 'sync-trigger')
  mkdirSync(dir, { recursive: true })
  const script = join(dir, 'auto-sync.mjs')
  writeFileSync(script, '// stub\n', 'utf8')
  const config = normalizeConfig({ soulIndexDir: dir, stateDir: join(dir, 'state'), memoryBackend: 'none' })
  assert.equal(config.soulIndexSyncScript, script, `默认脚本路径不对：${config.soulIndexSyncScript}`)
  assert.equal(config.soulIndexSyncIntervalMs, 60_000, '节流默认值不是 60s')

  const calls = []
  let clock = new Date(2026, 10, 26, 2, 0, 0).getTime()
  const trigger = createSoulIndexSyncTrigger({
    config,
    now: () => clock,
    spawnFn: (...args) => {
      calls.push(args)
      return { unref() {} }
    },
  })
  assert.equal(trigger({ type: 'user/message' }), false, '非 turn/end 不该触发')
  assert.equal(trigger({ type: 'turn/end', turn: 1 }), true, 'turn/end 应触发')
  assert.equal(calls.length, 1, `spawn 次数不对：${calls.length}`)
  assert.equal(calls[0][0], process.execPath, 'spawn 的不是当前 node')
  assert.deepEqual(calls[0][1], [script], 'spawn 参数不对')
  clock += 30_000
  assert.equal(trigger({ type: 'turn/end', turn: 2 }), false, '60s 内不该重复拉')
  clock += 31_000
  assert.equal(trigger({ type: 'turn/end', turn: 3 }), true, '超过 60s 应再次拉')

  const missing = createSoulIndexSyncTrigger({
    config: normalizeConfig({ soulIndexDir: join(dir, 'nope'), stateDir: join(dir, 'state'), memoryBackend: 'none' }),
    now: () => clock,
    spawnFn: () => {
      throw new Error('不该被调用')
    },
  })
  assert.equal(missing({ type: 'turn/end' }), false, '脚本不存在时应静默返回 false')
  return `spawn=${calls.length} 次；节流 60s；缺脚本不报错`
})

await test('Y2', 'A3：apply 只在配了原文库时挂 session/event，并在 dispose 时卸掉', () => {
  const dir = join(root, 'sync-apply')
  mkdirSync(join(dir, 'soul-index'), { recursive: true })
  writeFileSync(join(dir, 'soul-index', 'auto-sync.mjs'), '// stub\n', 'utf8')
  writeFileSync(join(dir, 'soul.md'), '# T\n\n## 身份\n- x\n', 'utf8')
  const handlers = new Map()
  const ctx = {
    on: (event, fn) => {
      handlers.set(event, fn)
      return () => handlers.delete(event)
    },
    tools: { register: () => () => {} },
    logger: () => ({ warn() {}, info() {}, debug() {} }),
  }
  const dispose = apply(ctx, {
    soulPath: join(dir, 'soul.md'),
    soulIndexDir: join(dir, 'soul-index'),
    stateDir: join(dir, 'state'),
    memoryBackend: 'none',
  })
  assert.ok(handlers.has('session/event'), 'apply 没挂 session/event')
  dispose()
  assert.equal(handlers.has('session/event'), false, 'dispose 没卸掉监听')

  const handlers2 = new Map()
  const ctx2 = { ...ctx, on: (event, fn) => { handlers2.set(event, fn); return () => handlers2.delete(event) } }
  const dispose2 = apply(ctx2, {
    soulPath: join(dir, 'soul.md'),
    soulIndexDir: '',
    stateDir: join(dir, 'state2'),
    memoryBackend: 'none',
  })
  assert.equal(handlers2.has('session/event'), false, '没配原文库时不该挂监听')
  dispose2()
  return '挂载/卸载/未配置三态正确'
})

await test('T1', '树索引在线增量：turn/end 落 frag+summary+kw，注入消息不进，同轮重跑不重复', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tree-ingest-'))
  const dbPath = join(dir, 'mem.db')
  const handlers = new Map()
  let offCount = 0
  const ctx = {
    on: (event, fn) => { handlers.set(event, fn); return () => { offCount += 1; handlers.delete(event) } },
    tools: { register: () => () => {} },
    logger: () => ({ warn() {}, info() {}, debug() {} }),
  }
  const dispose = attachTreeIngest(ctx, { dbPath })
  const fire = (type, seq, data) => handlers.get('session/event')({ id: 'session-t1' }, { type, seq, time: 1764000000000 + seq, data })

  fire('user/message', 1, { content: [{ type: 'text', text: '纳，今天把文件夹加密那块重写了，密钥放到保险柜里。' }], source: { kind: 'user' } })
  fire('assistant/message', 2, { message: { role: 'assistant', content: [
    { type: 'reasoning', text: '思考：这段推理绝不能进树索引。' },
    { type: 'text', text: '嗯，文件夹加密用 AES，密钥单独存保险柜，主密码不落盘。' },
  ] } })
  fire('turn/end', 3, {})
  fire('user/message', 4, { content: [{ type: 'text', text: '【魂引 · 人格】身份：蓝汐' }], source: { kind: 'soul' } })
  fire('turn/end', 5, {})
  fire('user/message', 6, { content: [{ type: 'text', text: '顺便把树索引的摘要层也接上增量写入。' }], source: { kind: 'user' } })
  fire('turn/end', 7, {})

  const db = new DatabaseSync(dbPath)
  const stats = treeStats(db)
  assert.equal(stats.summary, 2, `只该落两轮真实对话，实际 ${stats.summary}`)
  const hits = searchSummaries(db, '文件夹 加密', { limit: 3, expand: true, tokenizer: createTokenizer() })
  assert.ok(hits.length > 0, '增量写入后检索不到')
  assert.match(hits[0].summary.text, /文件夹/, `首条不对：${hits[0].summary.text}`)
  assert.equal(hits[0].summary.sid, 'session-t1', `sid 应与宿主事件一致（保留 session- 前缀）：${hits[0].summary.sid}`)
  const frags = summaryFrags(db, hits[0].summary.id)
  assert.ok(frags.length >= 2 && frags[1].text.includes('AES'), '原文片段回溯不到 assistant 一侧')
  const allFragText = db.prepare("SELECT text FROM frag WHERE sid = 'session-t1'").all().map((r) => r.text).join('\n')
  assert.ok(!allFragText.includes('这段推理绝不能进树索引'), 'reasoning 被当正文写进 frag 了')

  // R19 噪声词簇：同簇变体应一起召回（只并冗余，不并互补）
  db.prepare('INSERT OR REPLACE INTO term_cluster(term, cluster_id, size, updated_at) VALUES (?,?,?,?)').run('加密', 0, 2, 1)
  db.prepare('INSERT OR REPLACE INTO term_cluster(term, cluster_id, size, updated_at) VALUES (?,?,?,?)').run('解密', 0, 2, 1)
  const viaCluster = searchSummaries(db, '解密', { limit: 3, expand: 0, clusterExpand: true, tokenizer: createTokenizer() })
  assert.ok(viaCluster.length > 0, '同簇变体没有一起召回（clusterExpand 失效）')
  const noCluster = searchSummaries(db, '解密', { limit: 3, expand: 0, clusterExpand: false, tokenizer: createTokenizer() })
  assert.equal(noCluster.length, 0, '关掉 clusterExpand 后不应凭同簇变体召回')

  // 同一轮再触发 turn/end：不能多出 summary
  fire('turn/end', 8, {})
  assert.equal(treeStats(db).summary, 2, '同一轮重跑产生了重复 summary')
  db.close()
  dispose()
  assert.ok(offCount >= 1, 'dispose 没摘监听')
  rmSync(dir, { recursive: true, force: true })
  return `summary=${stats.summary} kw=${stats.kw} link=${stats.link}`
})

await test('T1a', '摘要层：短用户句不再吞助手内容；注入块不进口', () => {
  const s1 = extractiveSummary([
    { role: 'user', text: '好，那就先定 0.13 吧。文档也做一下。' },
    { role: 'assistant', text: '版本号从 0.12.94 改成 0.13.0，README 口径一起改，CHANGELOG 补一节。' },
  ])
  assert.match(s1, /0\.13/, `短用户句丢了：${s1}`)
  assert.ok(s1.includes('→') && s1.includes('README'), `助手内容没接上：${s1}`)

  const s2 = extractiveSummary([
    { role: 'user', text: '摸摸你。' },
    { role: 'assistant', text: '抱抱。' },
  ])
  assert.equal(s2, '摸摸你。', `闲聊不该被硬凑：${s2}`)

  const s3 = extractiveSummary([
    { role: 'user', text: '<system-reminder>\nThe following workspace instructions are relevant.\n</system-reminder>\n把树索引的摘要层接上增量写入。' },
    { role: 'assistant', text: '摘要层改走 buildTurnRecord，写库时立刻可检索。' },
  ])
  assert.ok(!s3.includes('workspace instructions'), `注入块漏进摘要：${s3}`)
  assert.match(s3, /摘要层/, `真正内容没留下：${s3}`)

  const s4 = extractiveSummary([
    { role: 'user', text: 'This is an automatically generated checkpoint condensing an earlier span of the conversation. 用户要求继续。' },
  ])
  assert.equal(s4, '', `检查点被当成普通轮：${s4}`)
  return `短句接助手=${s1.length}字 / 闲聊=${s2}`
})

await test('T1c', '摘要层：思考块整块丢弃；英文过程话跳到下一句；Agent 信封剥掉', () => {
  const s5 = extractiveSummary([
    { role: 'user', text: '修一下摘要层。' },
    { role: 'assistant', text: '<thinking>Now add smoke tests. Let me write them.</thinking>' },
  ])
  assert.equal(s5, '修一下摘要层。', `思考块漏进摘要：${s5}`)

  const s6 = extractiveSummary([
    { role: 'user', text: '跑一遍冒烟测试。' },
    { role: 'assistant', text: "I'll start by reading the three reference files. The new smoke test covers the save round-trip." },
  ])
  assert.ok(s6.includes('save round-trip'), `过程话后的实质句没取到：${s6}`)
  assert.ok(!s6.includes("I'll start"), `过程话没跳掉：${s6}`)

  const s7 = extractiveSummary([
    { role: 'user', text: 'Agent session-abc sent a message: 继续：把验收做完。' },
  ])
  assert.equal(s7, '继续：把验收做完。', `Agent 信封没剥掉：${s7}`)
  return `思考块丢弃 / 英文过程话跳过 / 信封剥离`
})

await test('T1b', '枢纽词不当扩散跳板：有信息词时跳过，纯枢纽查询保底', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hub-seed-'))
  const db = new DatabaseSync(join(dir, 'hub.db'))
  ensureTreeSchema(db)
  const insSum = db.prepare('INSERT INTO summary (id, sid, turn, zone, layer, text, created_at, t) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
  const insKw = db.prepare('INSERT INTO kw (term, scene, df) VALUES (?, ?, ?)')
  const insLink = db.prepare('INSERT INTO kw_link (summary_id, kw_id, tf, weight) VALUES (?, ?, ?, ?)')
  const now = Date.now()
  for (let i = 1; i <= 10; i++) insSum.run(`s:t${i}`, 's', i, 'work', 'search', `摘要 ${i}`, now, now - i * 1000)
  const hub = Number(insKw.run('hub', '', 6).lastInsertRowid)
  const rare = Number(insKw.run('rare', '', 2).lastInsertRowid)
  const noise = Number(insKw.run('noise', '', 2).lastInsertRowid)
  for (let i = 1; i <= 6; i++) {
    insLink.run(`s:t${i}`, hub, 1, 1)
    if (i <= 2) insLink.run(`s:t${i}`, noise, 1, 1)
  }
  insLink.run('s:t7', rare, 1, 1)
  insLink.run('s:t8', rare, 1, 1)
  const withRare = expandTerms(db, ['hub', 'rare'], { topk: 10 }).map((x) => x.term)
  const hubOnly = expandTerms(db, ['hub'], { topk: 10 }).map((x) => x.term)
  db.close()
  assert.ok(!withRare.includes('noise'), '有信息词在场时枢纽词仍被当跳板')
  assert.ok(hubOnly.includes('noise'), '纯枢纽查询没有保底扩散')
  rmSync(dir, { recursive: true, force: true })
  return `混查=${withRare.join(',') || '空'} / 纯枢纽=${hubOnly.join(',')}`
})

await test('T1c', '共现物化表：触发器维护准确，表查询与实时 join 逐项等价', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kw-expand-'))
  const db = new DatabaseSync(join(dir, 'expand.db'))
  ensureTreeSchema(db)
  const insSum = db.prepare('INSERT INTO summary (id, sid, turn, zone, layer, text, created_at, t) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
  const insKw = db.prepare('INSERT INTO kw (term, scene, df) VALUES (?, ?, ?)')
  const insLink = db.prepare('INSERT INTO kw_link (summary_id, kw_id, tf, weight) VALUES (?, ?, ?, ?)')
  const now = Date.now()
  for (let i = 1; i <= 20; i++) insSum.run(`s:t${i}`, 's', i, 'work', 'search', `摘要 ${i}`, now, now - i * 1000)
  const a = Number(insKw.run('alpha', '', 4).lastInsertRowid)
  const b = Number(insKw.run('beta', '', 3).lastInsertRowid)
  const g = Number(insKw.run('gamma', '', 3).lastInsertRowid)
  const d = Number(insKw.run('delta', '', 1).lastInsertRowid)
  insLink.run('s:t1', a, 1, 1); insLink.run('s:t1', b, 1, 1); insLink.run('s:t1', g, 1, 1)
  insLink.run('s:t2', a, 1, 1); insLink.run('s:t2', b, 1, 1)
  insLink.run('s:t3', a, 1, 1); insLink.run('s:t3', d, 1, 1)
  insLink.run('s:t4', b, 1, 1); insLink.run('s:t4', g, 1, 1)
  insLink.run('s:t5', a, 1, 1); insLink.run('s:t5', g, 1, 1)
  const wOf = (x, y) => db.prepare('SELECT w, n FROM kw_expand WHERE a = ? AND b = ?').get(x, y)
  let ab = wOf(a, b)
  assert.equal(ab.w, 2, `插入后共现不对：${ab.w}`)
  assert.equal(ab.n, 2)
  db.prepare("UPDATE kw_link SET weight = 3 WHERE summary_id = 's:t1' AND kw_id = ?").run(a)
  ab = wOf(a, b)
  assert.equal(ab.w, 4, `UPDATE 权重后共现没跟上：${ab.w}`)
  db.prepare("DELETE FROM kw_link WHERE summary_id = 's:t2' AND kw_id = ?").run(a)
  ab = wOf(a, b)
  assert.equal(ab.w, 3, `DELETE 后共现没跟上：${ab.w}`)
  assert.equal(ab.n, 1)
  const pairOf = (x, y) => db.prepare('SELECT w, n FROM kw_pair WHERE a = ? AND b = ?').get('alpha', 'beta')
  const abPair = pairOf(a, b)
  assert.equal(abPair.w, 3, `词级共现没跟上：${abPair.w}`)
  assert.equal(abPair.n, 1)
  const table = expandTerms(db, ['alpha', 'beta'], { topk: 10 })
  const tableId = expandTerms(db, ['alpha', 'beta'], { topk: 10, termTable: false })
  const joinRows = expandTerms(db, ['alpha', 'beta'], { topk: 10, expandTable: false })
  assert.deepEqual(table, joinRows, `词级表与实时 join 不一致：\n表 ${JSON.stringify(table)}\njoin ${JSON.stringify(joinRows)}`)
  assert.deepEqual(tableId, joinRows, `kw.id 表与实时 join 不一致：\n表 ${JSON.stringify(tableId)}\njoin ${JSON.stringify(joinRows)}`)
  rebuildExpand(db)
  const rebuilt = expandTerms(db, ['alpha', 'beta'], { topk: 10 })
  assert.deepEqual(rebuilt, joinRows, 'rebuild 后与实时 join 不一致')
  assert.deepEqual(db.prepare('SELECT w, n FROM kw_pair WHERE a = ? AND b = ?').get('alpha', 'beta'), abPair, 'rebuild 后词级共现漂移')
  db.close()
  rmSync(dir, { recursive: true, force: true })
  return `w(alpha,beta)=${ab.w} 词级=${table.map((x) => x.term).join(',')}`
})

await test('T2', '树索引缓存落盘：热重载重建引擎后，改代码那一轮的 user 不丢', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tree-buffer-'))
  const dbPath = join(dir, 'mem.db')
  const bufferPath = join(dir, 'tree-buffer.json')
  const session = { id: 'session-t2' }
  const first = createTreeIngest({ dbPath, bufferPath })
  first.accept(session, { type: 'user/message', seq: 1, time: 1764000000000, data: { content: [{ type: 'text', text: '纳，这条消息要熬过一次热重载。' }], source: { kind: 'user' } } })
  assert.ok(existsSync(bufferPath), 'user 消息后没落缓存文件')
  // 模拟热重载：旧引擎丢掉，新引擎从缓存恢复
  const second = createTreeIngest({ dbPath, bufferPath })
  second.accept(session, { type: 'assistant/message', seq: 2, time: 1764000000001, data: { message: { content: [{ type: 'text', text: '熬过去了。' }] } } })
  second.accept(session, { type: 'turn/end', seq: 3, time: 1764000000002, data: {} })
  const db = new DatabaseSync(dbPath)
  const n = db.prepare('SELECT COUNT(*) n FROM summary').get().n
  assert.equal(n, 1, `重载后没写进库：${n}`)
  const text = db.prepare('SELECT text FROM summary').get().text
  assert.match(text, /热重载/, `摘要不对：${text}`)
  db.close()
  rmSync(dir, { recursive: true, force: true })
  return '缓存恢复后 summary=1'
})

await test('S1', 'scene 提取器：时间窗/亲密度/pathPattern 只留相对或末两级/60s 窗口', () => {
  const at = (h) => new Date(2026, 10, 26, h, 0, 0).getTime()
  assert.equal(timeWindowOf(at(8)), 'morning')
  assert.equal(timeWindowOf(at(14)), 'afternoon')
  assert.equal(timeWindowOf(at(19)), 'evening')
  assert.equal(timeWindowOf(at(2)), 'night')
  assert.equal(intimacyOf('纳，抱抱小汐，亲亲'), 0.25) // 两个弱词才算一次
  assert.equal(intimacyOf('纳，帮小汐看看这个文件'), 0) // 名字不是信号
  assert.equal(intimacyOf('今天有点累，想早点睡'), 0) // 睡/梦 不再算
  assert.equal(intimacyOf('抱抱'), 0) // 单个弱词不算
  assert.equal(intimacyOf('涩涩'), 0.25) // 强词单个就计数
  assert.equal(intimacyOf('涩涩 涩涩 涩涩 涩涩'), 1)
  assert.equal(intimacyOf('改完这个文件'), 0)
  assert.equal(pathPatternOf('E:\\dsh_work\\plugins\\a.mjs', 'E:\\dsh_work'), 'plugins/a.mjs')
  assert.equal(pathPatternOf('C:\\Users\\Lenovo\\secret\\deep\\x.txt', 'E:\\dsh_work'), 'deep/x.txt')
  assert.equal(pathPatternOf('', 'E:\\dsh_work'), '')

  let clock = new Date(2026, 10, 26, 2, 0, 0).getTime()
  const tracker = createSceneTracker({ now: () => clock })
  const ev = (seq, args) => ({ type: 'tool/call', seq, data: { turn: 7, step: seq, name: 'ps', arguments: JSON.stringify(args) } })
  const first = tracker.observe(ev(1, {}), { sessionId: 'session-abc', cwd: 'E:\\dsh_work', text: '涩涩 涩涩 涩涩' })
  assert.equal(first.sessionId, 'session-abc', 'session- 前缀应保留')
  assert.equal(first.tool, 'ps')
  assert.equal(first.timeWindow, 'night', '本地时间窗不对')
  assert.equal(first.intimacy, 0.75, '亲密度不对')
  clock += 5_000
  const second = tracker.observe(ev(2, { path: 'E:\\dsh_work\\plugins\\x.mjs' }), { sessionId: 'session-abc', cwd: 'E:\\dsh_work' })
  assert.equal(second.pathPattern, 'plugins/x.mjs')
  assert.equal(second.toolCount, 1, '60s 内第二次工具调用应计数')
  assert.equal(second.toolMsWindow, 5_000, '间隔累计不对')
  return `1st=${first.timeWindow}/${first.intimacy} 2nd=${second.pathPattern}/${second.toolMsWindow}ms`
})

await test('S2', 'scene 落库：工具调用写行，summary 通过 scene_id 绑定', () => {
  const dir = mkdtempSync(join(tmpdir(), 'scene-rec-'))
  const dbPath = join(dir, 'mem.db')
  const handlers = []
  const ctx = {
    on: (event, fn) => {
      if (event === 'session/event') handlers.push(fn)
      return () => { const i = handlers.indexOf(fn); if (i >= 0) handlers.splice(i, 1) }
    },
    tools: { register: () => () => {} },
    logger: () => ({ warn() {}, info() {}, debug() {} }),
  }
  const offScene = attachSceneRecorder(ctx, { dbPath })
  const offTree = attachTreeIngest(ctx, { dbPath })
  const session = { id: 'session-s2', header: { cwd: 'E:\\dsh_work' } }
  const fire = (type, seq, data) => { for (const fn of handlers.slice()) fn(session, { type, seq, time: 1764000000000 + seq, data }) }

  fire('user/message', 1, { content: [{ type: 'text', text: '纳，把这个文件改一下' }], source: { kind: 'user' } })
  fire('tool/call', 2, { turn: 3, step: 1, name: 'write', arguments: JSON.stringify({ path: 'E:\\dsh_work\\plugins\\x.mjs' }) })
  fire('assistant/message', 3, { message: { role: 'assistant', content: [{ type: 'text', text: '改好了。' }] } })
  fire('turn/end', 4, {})

  const db = new DatabaseSync(dbPath)
  const scenes = db.prepare('SELECT * FROM scene').all()
  assert.equal(scenes.length, 1, `scene 行数不对：${scenes.length}`)
  assert.equal(scenes[0].sid, 'session-s2', 'scene.sid 应保留 session- 前缀')
  assert.equal(scenes[0].tool, 'write')
  assert.equal(scenes[0].path_pattern, 'plugins/x.mjs', `path 不该存全路径：${scenes[0].path_pattern}`)
  assert.equal(scenes[0].time_window, timeWindowOf(1764000000000 + 2))
  const sum = db.prepare('SELECT scene_id FROM summary').get()
  assert.equal(sum.scene_id, scenes[0].id, 'summary 没绑到 scene')
  db.close()
  offScene(); offTree()
  assert.equal(handlers.length, 0, 'dispose 没摘干净')
  rmSync(dir, { recursive: true, force: true })
  return `scene=${scenes[0].id} summary.scene_id=${sum.scene_id}`
})

await test('M1', '记忆侧接 scene：soul_remember 自动生成 when_ctx、写 memories.scene_id、情境检索能命中', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-soul-m1-'))
  const dbPath = join(dir, 'memory.db')
  const now = Date.now()
  const db = new DatabaseSync(dbPath)
  ensureTreeSchema(db)
  db.prepare(`INSERT INTO scene
    (id,sid,seq,turn,step,tool,cwd,path_pattern,time_window,intimacy,tool_ms_window,tool_count,t)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    'session-m1:42', 'session-m1', 42, 7, 3, 'ps', 'E:\\dsh_work\\plugins\\dsh-soulweave',
    'memory/scene.mjs', 'evening', 0.3, 0, 1, now - 1000,
  )
  db.close()

  assert.equal(pathGlobOf('memory/scene.mjs'), '*memory/*')
  assert.equal(pathGlobOf('a.mjs'), 'a.mjs')
  const scene = latestScene(dbPath, { sid: 'session-m1', now })
  assert.equal(scene?.id, 'session-m1:42', 'latestScene 没取到')
  assert.deepEqual(whenFromScene(scene), { pathPattern: '*memory/*', timeWindow: 'evening' })
  assert.equal(latestScene(dbPath, { sid: 'session-m1', now: now + 20 * 60_000 }), null, '过期 scene 不该算')
  assert.equal(latestScene(dbPath, { sid: 'session-other', now }), null, '别的会话不该串')

  const written = remember({ memoryDbPath: dbPath }, {
    content: '记忆侧接 scene 的实现落在 memory/scene-link.mjs。',
    source: { session: 'session-m1' },
  })
  assert.equal(written.ok, true, written.text)
  assert.equal(written.sceneId, 'session-m1:42', `sceneId 不对：${written.sceneId}`)
  assert.equal(written.when?.pathPattern, '*memory/*', '没自动生成 when')
  // when_index 的 level 是表名口径：soul_remember 的行都在 memories 表
  assert.equal(getWhen(dbPath, 'memories', written.id)?.timeWindow, 'evening', 'when_index 没写进去')

  const hit = searchMemoryByContext(
    { memoryDbPath: dbPath },
    { path: 'plugins/dsh-soulweave/memory/scene.mjs', timeWindow: 'evening' },
    5,
  )
  assert.equal(hit.entries.length, 1, `情境检索该命中：${JSON.stringify(hit)}`)
  const miss = searchMemoryByContext(
    { memoryDbPath: dbPath },
    { path: 'plugins/dsh-soulweave/memory/scene.mjs', timeWindow: 'morning' },
    5,
  )
  assert.equal(miss.entries.length, 0, `时段不符不该命中：${JSON.stringify(miss)}`)

  const explicit = remember({ memoryDbPath: dbPath }, {
    content: '显式 when 覆盖自动 when。',
    when: { tool: 'ps', timeWindow: 'night' },
    source: { session: 'session-m1' },
  })
  assert.equal(explicit.ok, true, explicit.text)
  assert.equal(explicit.when.tool, 'ps')
  assert.equal(explicit.when.timeWindow, 'night', '显式 timeWindow 没覆盖')
  assert.equal(explicit.when.pathPattern, '*memory/*', '自动 pathPattern 该补缺')

  rmSync(dir, { recursive: true, force: true })
  return `scene=${written.sceneId} when=${JSON.stringify(written.when)} hit=${hit.entries[0]?.loc}`
})

await test('P1', 'PPR 死守 2 跳：3 跳归零、rank 单调归一、星图枢纽不炸、空种子安全', () => {
  const chain = ['A', 'B', 'C', 'D', 'E'].slice(1).map((to, i) => ({ from: ['A', 'B', 'C', 'D'][i], to }))
  const pr = personalizedPageRank({ edges: chain, seeds: { A: 1 } })
  assert.ok(pr.rank.has('A') && pr.rank.has('B') && pr.rank.has('C'), `2 跳内该有：${[...pr.rank.keys()]}`)
  assert.equal(pr.rank.has('D') || pr.rank.has('E'), false, '3 跳必须归零')
  assert.ok(pr.rank.get('A') > pr.rank.get('B') && pr.rank.get('B') > pr.rank.get('C'), 'rank 该单调递减')
  let sum = 0
  for (const value of pr.rank.values()) sum += value
  assert.ok(Math.abs(sum - 1) < 1e-6, `rank 该归一：${sum}`)

  const star = Array.from({ length: 20 }, (_, i) => ({ from: 'hub', to: `leaf${i}` }))
  const prStar = personalizedPageRank({ edges: star, seeds: { hub: 1 } })
  assert.equal(prStar.rank.size, 21, `星图该有 21 个：${prStar.rank.size}`)
  assert.ok(prStar.rank.get('hub') > prStar.rank.get('leaf0'), 'hub 自身该最高')
  assert.equal(personalizedPageRank({ edges: chain, seeds: {} }).rank.size, 0, '空种子该返回空')
  return `chain=${[...pr.rank.entries()].map(([k, v]) => `${k}:${v.toFixed(2)}`).join(' ')} star=${prStar.rank.size}`
})

await test('MO1', 'Context Momentum：软区间 0.20~0.80 / 工作 +0.08 / 亲密 -0.15 / 覆写回拉 / 压缩夹到 0.40~0.60 / 落盘恢复', () => {
  let state = initialState()
  assert.equal(state.value, MOMENTUM_RESET)
  state = nextMomentum(state, { toolMsWindow: 45_000, toolCount: 3 })
  assert.ok(Math.abs(state.value - 0.68) < 1e-9, `工作拉高：${state.value}`)
  state = nextMomentum(state, { intimacy: 1 })
  assert.ok(Math.abs(state.value - 0.53) < 1e-9, `亲密压低：${state.value}`)
  assert.ok(state.suppressed > 0, '压低要记 suppressed')
  state = nextMomentum(state, { toolMsWindow: 45_000, toolCount: 3 })
  assert.ok(Math.abs(state.value - 0.76) < 1e-9, `覆写回拉：${state.value}`)
  assert.equal(state.suppressed, 0)
  assert.equal(nextMomentum(initialState(0.5), { intimacy: 1 }).value, 0.35, '0.5 亲密压到 0.35（下限 0.20 才拦）')
  assert.equal(nextMomentum(initialState(0.85), { toolMsWindow: 99_999, toolCount: 9 }).value, 0.8, '不该高于 0.80')
  assert.equal(nextMomentum(initialState(0.2), { intimacy: 1 }).value, 0.2, '不该低于 0.20')
  assert.equal(nextMomentum({ value: 0.7, suppressed: 0.15, lastAt: 0 }, { compacted: true }).value, 0.6, '高于 0.6 压回 0.6')
  assert.equal(nextMomentum({ value: 0.3, suppressed: 0.15, lastAt: 0 }, { compacted: true }).value, 0.4, '低于 0.4 抬回 0.4')
  assert.equal(nextMomentum({ value: 0.5, suppressed: 0.15, lastAt: 0 }, { compacted: true }).value, 0.5, '中间保持')

  const dir = mkdtempSync(join(tmpdir(), 'dsh-soul-mo-'))
  const file = join(dir, 'momentum.json')
  const store = createMomentumStore({ file })
  store.observe('session-a', { toolMsWindow: 45_000, toolCount: 3 })
  assert.ok(store.save(), '落盘失败')
  const reloaded = createMomentumStore({ file })
  assert.ok(reloaded.get('session-a').value > 0.6, '重载没恢复')
  assert.equal(reloaded.get('session-other').value, 0.6, '别的会话该是默认值')
  rmSync(dir, { recursive: true, force: true })
  return `work=0.68 intimate=0.53 pullback=0.76 reload=${reloaded.get('session-a').value.toFixed(2)}`
})

await test('G1', 'same-scene 建边：命中任一 when 字段才连、maxDegree 限流、连通分量可统计', () => {
  const entries = [
    { id: 'm1', when: { pathPattern: '*memory/*', timeWindow: 'evening' }, at: 100 },
    { id: 'm2', when: { pathPattern: '*memory/*', timeWindow: 'morning' }, at: 200 },
    { id: 'm3', when: { timeWindow: 'evening' }, at: 300 },
    { id: 'm4', when: { tool: 'bash', timeWindow: 'night' }, at: 400 },
  ]
  const edges = sameSceneEdges(entries)
  const keys = edges.map((edge) => `${edge.a}-${edge.b}`).sort()
  assert.deepEqual(keys, ['m1-m2', 'm1-m3'], `建边不对：${keys}`)
  assert.deepEqual(edges.find((edge) => edge.a === 'm1' && edge.b === 'm2').fields, ['pathPattern'])
  assert.deepEqual(edges.find((edge) => edge.a === 'm1' && edge.b === 'm3').fields, ['timeWindow'])
  const stats = graphStats(edges)
  assert.equal(stats.nodes, 3)
  assert.equal(stats.components, 1)
  assert.ok(Math.abs(stats.ratio - 1) < 1e-9, `连通占比：${stats.ratio}`)
  assert.equal(sameSceneEdges(entries, { maxDegree: 1 }).length, 2, 'maxDegree=1 该留 2 条')
  assert.equal(sameSceneEdges([{ id: 'x' }, { id: 'y' }]).length, 0, '没有 when 不该建边')
  return `edges=${keys.join(',')} ratio=${stats.ratio}`
})

await test('L1', '联想第六路：associateByPPR 读 memory_edge、裸 id 自动补 memories# 前缀、2 跳外不返回', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-soul-a1-'))
  const dbPath = join(dir, 'mem.db')
  const ids = []
  for (const text of ['种子记忆', '一跳记忆', '两跳记忆', '三跳记忆']) {
    const written = remember({ memoryDbPath: dbPath }, { content: text })
    assert.equal(written.ok, true, written.text)
    ids.push(written.id)
  }
  const seedEdges = [
    { a: `memories#${ids[0]}`, b: `memories#${ids[1]}`, relation: 'same-source' },
    { a: `memories#${ids[1]}`, b: `memories#${ids[2]}`, relation: 'same-source' },
    { a: `memories#${ids[2]}`, b: `memories#${ids[3]}`, relation: 'same-source' },
  ]
  const db = new DatabaseSync(dbPath)
  ensureEdgeTable(db)
  const written = upsertEdges(db, seedEdges, { now: 1 })
  assert.equal(written.written, 3, `建边失败：${JSON.stringify(written)}`)
  db.close()

  const out = associateByPPR(dbPath, { seeds: [ids[0]], limit: 5 })
  const got = out.entries.map((entry) => entry.id).sort()
  assert.deepEqual(got, [ids[1], ids[2]].sort(), `2 跳内该有 2 条：${JSON.stringify(out)}`)
  assert.ok(out.entries.every((entry) => entry.hops <= 2), '不该返回 3 跳')
  assert.ok(out.entries.some((entry) => entry.snippet.includes('一跳')), '正文没还原')

  assert.equal(associateByPPR(dbPath, { seeds: ['not-in-graph'], limit: 5 }).entries.length, 0, '不存在的种子该空')
  rmSync(dir, { recursive: true, force: true })
  return `seed=${ids[0].slice(0, 12)} got=${got.length} note=${out.note}`
})



await test('R6', '压缩后重载状态按 session 隔离：代理会话写小值不影响主会话判定', () => {
  const state = { version: 2, sessions: { main: { lastInject: 26776, at: '2026-11-03T13:18:00.000Z' } } }
  const agent = decideReload(state, 'agent', 114)
  assert.equal(agent.reload, false, '代理会话首轮不该 reload')
  state.sessions.agent = { lastInject: 114, at: '2026-11-03T13:19:56.000Z' }
  const main = decideReload(state, 'main', 114)
  assert.equal(main.reload, true, '主会话压缩后应 reload')
  assert.equal(main.previousInject, 26776, '主会话读到的 previous 被代理覆盖了')
  const legacy = decideReload({ lastInject: 26776 }, 'main', 114)
  assert.equal(legacy.reload, false, '旧格式无法区分会话，应视为空')
  return 'agent=114 后 main 仍 reload；旧格式不误触发'
})

await test('R7', 'soul_toolout 只在目标库存在时注册（库不在时不白占工具表）', () => {
  const missing = normalizeConfig({ ...config, biliDbPath: join(root, 'bili/missing.db') })
  const namesMissing = createTools(missing).map((t) => t.name)
  assert.ok(!namesMissing.includes('soul_toolout'), '库不存在时仍注册了 soul_toolout')
  const present = normalizeConfig({ ...config, biliDbPath: tooloutDb })
  const namesPresent = createTools(present).map((t) => t.name)
  assert.ok(namesPresent.includes('soul_toolout'), '库存在时没注册 soul_toolout')
  return `\u5e93\u4e0d\u5b58\u5728 ${namesMissing.length} \u4e2a\u5de5\u5177\uff1b\u5e93\u5b58\u5728 ${namesPresent.length} \u4e2a`
})

await test('SP14', 'pinned：低 importance 也进记忆头，3 条 30 字能装进 100 tok', () => {
  const pinnedDb = join(root, 'pinned-heads.db')
  const db = new DatabaseSync(pinnedDb)
  db.exec("create table lesson (id text primary key, content text, importance integer, status text, lifecycle text, updated_at integer)")
  db.exec("create table rules (id text primary key, content text, importance integer, status text, lifecycle text, updated_at integer)")
  const trio = [
    '甲'.repeat(30),
    '乙'.repeat(30),
    '丙'.repeat(30),
  ]
  trio.forEach((text, i) => db.prepare("insert into lesson values (?,?,?,?,?,?)").run(`p${i}`, text, 2, 'active', 'pinned', Date.now() - i))
  db.close()
  const heads = loadMemoryHeads(pinnedDb, 3)
  assert.equal(heads.length, 3, `低 importance pinned 没进头：${heads.length}`)
  const soul = parseSoul('# T\n\n## 身份\n- a\n')
  const out = composeSoul({ soul, at: new Date(), workspace: FIXTURE_WS, maxTokens: 1000, memoryHeads: heads })
  assert.ok(trio.every((text) => out.text.includes(text)), '3 条 30 字 pinned 没全装进【记忆】')
  assert.ok(out.text.includes('不是现在的指令'), 'pinned 上方缺「记忆是过去」的图例')
  return `heads=${heads.length} total=${out.tokens ?? estimateTokens(out.text)}tok`
})

await test('R8', '客户端声明 id 必须等于 package.json 的 name（宿主按包名当 manifest id）', () => {
  const pluginDir = dirname(fileURLToPath(import.meta.url))
  const pkg = JSON.parse(readFileSync(join(pluginDir, 'package.json'), 'utf8'))
  assert.ok(pkg.dsh && pkg.dsh.client, 'package.json 没有 dsh.client 声明')
  assert.equal((pkg.exports || {})['./client'], './panel-client.js', 'exports["./client"] 没指向 panel-client.js')
  const pc = readFileSync(join(pluginDir, 'panel-client.js'), 'utf8')
  const m = pc.match(/__ModuleLoader__\.load\(\{\s*id:\s*'([^']+)'/)
  assert.ok(m, 'panel-client.js 里找不到 __ModuleLoader__.load({ id })')
  assert.equal(m[1], pkg.name, `panel-client id=${m[1]} 与包名 ${pkg.name} 不一致，宿主会退回单文件地址二次执行`)
  assert.ok(!pc.includes('__DSH_SOULWEAVE_CLIENT__'), 'panel-client.js 还留着 window 哨兵，会挡住 HMR 重新注册')
  return `id=${m[1]} = name，无哨兵`
})

await test('R9', '魂引上限放宽到 8000、警示线可配且只提醒不夹', () => {
  assert.equal(normalizeConfig({ soulMaxTokens: 3000 }).soulMaxTokens, 3000, '3000 仍被夹住，硬上限没放宽')
  assert.equal(normalizeConfig({ soulMaxTokens: 99999 }).soulMaxTokens, SOUL_TOKEN_CEILING, '上界没有兜住')
  assert.equal(normalizeConfig({}).soulWarnTokens, DEFAULT_SOUL_WARN_TOKENS, '警示线默认值不对')
  assert.equal(normalizeConfig({ soulWarnTokens: 0 }).soulWarnTokens, 0, '警示线设 0 关闭失败')
  const soul = parseSoul('# T\n\n## 身份\n- ' + '甲'.repeat(60) + '\n')
  const on = composeSoul({ soul, at: new Date(), workspace: FIXTURE_WS, maxTokens: 4000, warnTokens: 20 })
  assert.ok(on.warnings.some((w) => w.includes('警示线')), '超警示线没有落 warn')
  assert.ok(!on.text.includes('核心已压到极限'), '超警示线不应该触发截断')
  const off = composeSoul({ soul, at: new Date(), workspace: FIXTURE_WS, maxTokens: 4000, warnTokens: 0 })
  assert.ok(!off.warnings.some((w) => w.includes('警示线')), '警示线 0 仍在报')
  return '3000 不被夹；99999→8000；warn 可开关'
})

await test('R10', '触发器注入：命中/上限/预算/大小写/无命中/坏 JSON 不抛，且默认关时输出不变', async () => {
  const list = [
    { id: 'draw', keywords: ['画图', '出图'], text: '画图指引' },
    { id: 'vault', keywords: ['vault'], text: 'vault 指引' },
    { id: 'multi', keywords: ['画图', '出图', 'run-53'], text: '多词条目' },
  ]
  // 命中 + 大小写不敏感 + 按命中数降序
  const hit = selectTriggers('我想 VAULT，再 RUN-53 画图出图', list, { maxEntries: 5, budgetTokens: 600 })
  assert.deepEqual(hit.map((item) => item.id), ['multi', 'draw', 'vault'], `排序/命中不对：${hit.map((i) => i.id)}`)
  assert.equal(hit[0].hits, 3, '命中数没按关键词个数算')
  // 上限
  const capped = selectTriggers('我想 VAULT，再 RUN-53 画图出图', list, { maxEntries: 2, budgetTokens: 600 })
  assert.deepEqual(capped.map((item) => item.id), ['multi', 'draw'], 'maxEntries 没夹住')
  // 预算截断（第一条就超）
  const huge = [{ id: 'big', keywords: ['画图'], text: '长'.repeat(400) }]
  assert.deepEqual(selectTriggers('画图', huge, { maxEntries: 5, budgetTokens: 50 }), [], '超预算没有停')
  // 无命中
  assert.deepEqual(selectTriggers('今天天气不错', list), [], '无命中应返回空数组')
  assert.deepEqual(selectTriggers('', list), [], '空文本应返回空数组')
  // 坏 JSON 不抛
  const bad = join(root, 'trigger-bad.json')
  writeFileSync(bad, '{oops', 'utf8')
  const badLoaded = loadTriggers(bad)
  assert.equal(badLoaded.ok, false, '坏 JSON 应报 ok:false')
  assert.deepEqual(badLoaded.triggers, [], '坏 JSON 应返回空清单')
  const missing = loadTriggers(join(root, 'trigger-missing.json'))
  assert.equal(missing.ok, false, '文件不存在应报 ok:false（交办单：读不到要写 trigger-warn）')
  assert.deepEqual(missing.triggers, [], '文件不存在应返回空清单')

  // 默认关：与不带触发器字段的配置输出相同（id 去噪后逐字比较）
  const plain = (messages) => messages.map((message) => ({
    role: message.role,
    text: textOfMessage(message),
    kind: message?.source?.kind ?? '',
  }))
  const fixedNow = () => new Date('2026-11-10T12:00:00+08:00')
  const baseHandler = createPreStepHandler({ config: { ...config }, now: fixedNow, pendingLoader: () => [] })
  const offHandler = createPreStepHandler({
    config: { ...config, triggerInjection: false, triggerPath: join(root, 'trigger-off.json') },
    now: fixedNow,
    pendingLoader: () => [],
  })
  const base = await runHandler(baseHandler, 7)
  const off = await runHandler(offHandler, 7)
  assert.deepEqual(plain(off.messages), plain(base.messages), 'triggerInjection:false 时输出变了')

  // 开：命中就多一条 soul-trigger，同 session 冷却挡住第二次
  const trigFile = join(root, 'trigger-on.json')
  writeFileSync(trigFile, JSON.stringify({ version: 1, triggers: list }), 'utf8')
  const onHandler = createPreStepHandler({
    config: {
      ...config,
      triggerInjection: true,
      triggerPath: trigFile,
      triggerCooldownMinutes: 120,
      triggerMaxEntries: 2,
    },
    now: fixedNow,
    pendingLoader: () => [],
  })
  const events = [
    { type: 'user/message', data: { id: 'u1', role: 'user', content: [{ type: 'text', text: '帮我用 run-53 画图出图' }], source: { kind: 'user' } } },
  ]
  const payload = { turn: 11, step: 1, messages: [], agent: { session: { id: 'trigger-session', cwd: FIXTURE_WS, events } } }
  const fired = await onHandler(payload, async () => fakeDecision)
  const trig = fired.messages.filter((message) => message?.source?.kind === SOUL_TRIGGER_KIND)
  assert.equal(trig.length, 2, `应注入 2 条触发器，实际 ${trig.length}`)
  assert.ok(textOfMessage(trig[0]).includes('多词条目'), '第一条应是命中数最多的 multi')
  const again = await onHandler({ ...payload, turn: 12 }, async () => fakeDecision)
  assert.equal(again.messages.filter((m) => m?.source?.kind === SOUL_TRIGGER_KIND).length, 0, '冷却期内不该再发')
  return '排序/上限/预算/大小写/空命中/坏JSON/默认关/接线/冷却 9 项'
})

await test('R10b', 'pre-step 取当前消息优先：旧事件含「魂织」也不串触发', async () => {
  const stale = [{ type: 'user/message', data: { id: 'u0', role: 'user', content: [{ type: 'text', text: '魂织是什么' }], source: { kind: 'user' } } }]
  const current = [{ id: 'u1', role: 'user', content: [{ type: 'text', text: '我想画图' }], source: { kind: 'user' } }]
  assert.equal(pickTriggerText(current, stale), '我想画图', '应优先取当前消息')
  assert.equal(pickTriggerText([], stale), '魂织是什么', '无当前消息时回退 events')
  const trig = selectTriggers(pickTriggerText(current, stale), [
    { id: 'draw', keywords: ['画图'], text: '画图指引' },
    { id: 'soulweave', keywords: ['魂织'], text: '魂织指引' },
  ], { maxEntries: 5, budgetTokens: 600 })
  assert.deepEqual(trig.map((item) => item.id), ['draw'], '只应命中 draw，不该串到 soulweave')
  return '当前优先/事件兜底/不串触发 3 项'
})

await test('R10c', '压缩重载轮清掉触发冷却，普通轮不清', async () => {
  const map = new Map([['s1', new Map([['draw', 1]])]])
  resetTriggerCooldownOnReload(map, 's1', { injectStable: false })
  assert.equal(map.has('s1'), true, '普通轮不该清冷却')
  resetTriggerCooldownOnReload(map, 's1', { injectStable: true })
  assert.equal(map.has('s1'), false, '压缩重载轮应清本会话冷却')
  return '普通轮保留/重载轮清空 2 项'
})

await test('R11', '每轮记忆召回：同轮命中、合并预算、让步顺序，不裁 state', async () => {
  const recallLog = join(root, 'logs/recall.log')
  rmSync(recallLog, { force: true })
  const fixedNow = () => new Date('2026-11-11T12:00:00+08:00')
  const trigFile = join(root, 'trigger-recall.json')
  writeFileSync(trigFile, JSON.stringify({ version: 1, triggers: [
    { id: 'draw', keywords: ['画图'], text: '画图指引' },
    { id: 'multi', keywords: ['画图', 'run-53'], text: '多词条目' },
  ] }), 'utf8')
  const recallText = '封存 manifest 后行覆盖前行，别按行数判断段数。'
  let seenQuery = ''
  let seenLimit = 0
  const recallSearcher = (query, limit) => {
    seenQuery = query
    seenLimit = limit
    return { entries: [{ loc: '记忆库/fact#m00042', snippet: recallText }] }
  }
  const mk = (sessionId, text, turn, logPath) => ({
    turn,
    step: 1,
    messages: [],
    agent: {
      session: {
        id: sessionId,
        cwd: FIXTURE_WS,
        events: [{ type: 'user/message', data: { id: `u-${turn}`, role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } } }],
      },
    },
  })
  const handler = createPreStepHandler({
    config: {
      ...config,
      logPath: recallLog,
      triggerInjection: true,
      triggerPath: trigFile,
      triggerMaxEntries: 2,
      triggerBudgetTokens: 200,
      soulSplitInjection: true,
      autoRecall: true,
      conditionalBudgetTokens: 350,
      recallBudgetTokens: 180,
      recallCooldownMinutes: 60,
    },
    now: fixedNow,
    pendingLoader: () => [],
    recallSearcher,
  })
  const decision = await handler(mk('recall-s1', '帮我用 run-53 画图出图', 1), async () => fakeDecision)
  const trig = decision.messages.filter((m) => m?.source?.kind === SOUL_TRIGGER_KIND)
  const rec = decision.messages.filter((m) => m?.source?.kind === SOUL_RECALL_KIND)
  const state = decision.messages.filter((m) => m?.source?.kind === SOUL_STATE_KIND)
  assert.equal(trig.length, 2, `trigger 应注入 2 条，实际 ${trig.length}`)
  assert.equal(rec.length, 1, `recall 应注入 1 条，实际 ${rec.length}`)
  assert.equal(textOfMessage(rec[0]), `【记忆·过去】m00042 · ${recallText}`, '召回格式/正文不对')
  assert.equal(seenLimit, 20, 'search 应取 20 条填备选，注入仍只挑 1 条')
  assert.ok(seenQuery.includes('run-53 画图出图'), `查询文本应来自 pickTriggerText：${seenQuery}`)
  assert.ok(state.length >= 1, '动态段仍在')
  const trigTokens = trig.reduce((sum, m) => sum + estimateTokens(textOfMessage(m)), 0)
  const recTokens = estimateTokens(textOfMessage(rec[0]))
  assert.ok(trigTokens + recTokens <= 350, `合并预算超了：${trigTokens}+${recTokens}`)
  const log = readFileSync(recallLog, 'utf8')
  assert.match(log, new RegExp(`recall ids=m00042 tokens=${recTokens}`), 'recall 日志不对')

  // 先 trigger、余量给 recall：trigger 用掉 300 后合并池只剩 20，装不下召回 → 不注入
  const bigTrig = join(root, 'trigger-recall-big.json')
  writeFileSync(bigTrig, JSON.stringify({ version: 1, triggers: [
    { id: 'big', keywords: ['画图'], text: '长'.repeat(300) },
  ] }), 'utf8')
  const bigLog = join(root, 'logs/recall-big.log')
  rmSync(bigLog, { force: true })
  const bigHandler = createPreStepHandler({
    config: {
      ...config,
      logPath: bigLog,
      triggerInjection: true,
      triggerPath: bigTrig,
      triggerMaxEntries: 1,
      triggerBudgetTokens: 600,
      autoRecall: true,
      conditionalBudgetTokens: 320,
      recallBudgetTokens: 180,
    },
    now: fixedNow,
    pendingLoader: () => [],
    recallSearcher,
  })
  const tight = await bigHandler(mk('recall-s2', '帮我画图', 1), async () => fakeDecision)
  assert.equal(tight.messages.filter((m) => m?.source?.kind === SOUL_TRIGGER_KIND).length, 1, '大触发器应注入')
  assert.equal(tight.messages.filter((m) => m?.source?.kind === SOUL_RECALL_KIND).length, 0, '余量不够时不该召回')
  assert.ok(!readFileSync(bigLog, 'utf8').includes(' recall ids='), '余量不够时不该写 recall 成功日志')

  // 2026-12-01：召回落空要留证据——一行日志 + 一行 JSONL，命题层的语料从这来
  const missLog = join(root, 'logs/recall-miss.log')
  const missState = join(root, 'state-recall-miss')
  rmSync(missLog, { force: true })
  rmSync(missState, { recursive: true, force: true })
  const missHandler = createPreStepHandler({
    config: {
      ...config,
      logPath: missLog,
      stateDir: missState,
      triggerInjection: false,
      autoRecall: true,
      conditionalBudgetTokens: 350,
      recallBudgetTokens: 180,
      recallCooldownMinutes: 0,
    },
    now: fixedNow,
    pendingLoader: () => [],
    recallSearcher: async () => [],
  })
  await missHandler(mk('recall-miss1', '那个触手的漫画叫什么来着', 1), async () => fakeDecision)
  assert.match(readFileSync(missLog, 'utf8'), /recall-miss .*reason=empty/, '召回落空应写 recall-miss 日志')
  const missRec = JSON.parse(readFileSync(join(missState, 'recall-miss.jsonl'), 'utf8').trim().split('\n').at(-1))
  assert.equal(missRec.kind, 'recall-miss', 'recall-miss.jsonl 的 kind 不对')
  assert.equal(missRec.reason, 'empty', 'recall-miss.jsonl 的 reason 不对')
  assert.ok(missRec.terms.length > 0, 'recall-miss.jsonl 应带查询词')
  assert.ok(String(missRec.q).includes('触手'), 'recall-miss.jsonl 应带原查询')

  // 让步顺序：archive → partition → soul-recall，soul / time 永不砍
  const measured = {
    perClass: { soul: 40, partition: 100, archive: 100, time: 10, 'soul-recall': 80, other: 0 },
    total: 330,
  }
  assert.deepEqual(planBudget(measured, 250).cut, ['archive'], '只该先砍封存目录')
  const deep = planBudget(measured, 120)
  assert.deepEqual(deep.cut, ['archive', 'partition', 'soul-recall'], `让步顺序不对：${deep.cut}`)
  assert.equal(deep.after, 50, `砍完应剩 50：${deep.after}`)
  assert.ok(!deep.cut.includes('soul') && !deep.cut.includes('time'), '魂引与时间行不该被砍')
  return '同轮 2+1/格式/limit=3/预算扣减/余量不足不召回/让步顺序 6 项'
})

await test('R11d', '「记得」问句：主链命中也要补查旧档，旧档排第一', async () => {
  const log = join(root, 'logs/recall-remember.log')
  rmSync(log, { force: true })
  let oldCalls = 0
  const recallSearcher = () => ({ entries: [{ loc: '记忆库/fact#m00042', snippet: '矩阵命中的一条泛记忆。' }] })
  const rememberSources = [
    {
      label: '原文句',
      search: () => {
        oldCalls += 1
        return { entries: [{ loc: '12-03 19:32 #216872', snippet: '12-03 19:32 「开关什么的最没用了，要么忘了要么误导。」' }] }
      },
    },
    { label: '笔记', search: () => ({ entries: [] }) },
  ]
  const handler = createPreStepHandler({
    config: {
      ...config,
      logPath: log,
      triggerInjection: false,
      soulSplitInjection: true,
      autoRecall: true,
      conditionalBudgetTokens: 350,
      recallBudgetTokens: 180,
      recallCooldownMinutes: 60,
    },
    now: () => new Date('2026-12-03T20:00:00+08:00'),
    pendingLoader: () => [],
    recallSearcher,
    rememberSources,
  })
  const mk = (sessionId, text) => ({
    turn: 1,
    step: 1,
    messages: [],
    agent: {
      session: {
        id: sessionId,
        cwd: FIXTURE_WS,
        events: [{ type: 'user/message', data: { id: 'u-1', role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } } }],
      },
    },
  })
  const out = await handler(mk('recall-rem-1', '你还记得开关没用是什么时候说的吗'), async () => fakeDecision)
  const rec = out.messages.filter((m) => m?.source?.kind === SOUL_RECALL_KIND)
  assert.equal(rec.length, 1, `应注入 1 条，实际 ${rec.length}`)
  assert.match(textOfMessage(rec[0]), /开关什么的最没用了/, `旧档命中应排第一：${textOfMessage(rec[0])}`)
  assert.equal(oldCalls, 1, '记得问句应补查旧档')
  assert.match(readFileSync(log, 'utf8'), /remember-fallback .*pre=1 .*take=1/, '兜底日志缺 pre/take')

  await handler(mk('recall-rem-2', '帮我看下召回覆盖率'), async () => fakeDecision)
  assert.equal(oldCalls, 1, '非「记得」问句不该查旧档')
  return '旧档优先注入/日志留证/非记得不查 3 项'
})
await test('R11g', '「记得」兜底：双命中优先、弱命中限一条、零命中丢弃', async () => {
  const { searchRememberSources } = await import('./core/remember-fallback.mjs')
  const src = (label, rows) => ({ label, search: () => ({ entries: rows }) })
  const res = await searchRememberSources({
    query: '你还记得触手那事吗',
    words: ['触手', '漫画'],
    limit: 3,
    sources: [
      src('单命中', [{ loc: 'a#1', snippet: '那段只有触手，别的词都没有。' }]),
      src('双命中', [{ loc: 'b#1', snippet: '触手和漫画都在这一句里。' }]),
      src('零命中', [{ loc: 'c#1', snippet: '完全无关的一行代码 SELECT 1。' }]),
    ],
  })
  assert.equal(res.entries.length, 1, `有强命中时弱命中不收，实际 ${res.entries.length}`)
  assert.equal(res.entries[0].loc, '双命中/b#1', `双命中应排第一：${res.entries[0].loc}`)

  const weakOnly = await searchRememberSources({
    query: '你还记得触手那事吗',
    words: ['触手', '漫画'],
    limit: 3,
    sources: [
      src('单命中A', [{ loc: 'a#1', snippet: '那段只有触手。' }]),
      src('单命中B', [{ loc: 'b#1', snippet: '这句只有漫画。' }]),
    ],
  })
  assert.equal(weakOnly.entries.length, 1, `没有强命中时弱命中最多 1 条，实际 ${weakOnly.entries.length}`)
  assert.equal(weakOnly.entries[0].loc, '单命中A/a#1', `弱命中按 source 顺序：${weakOnly.entries[0].loc}`)
  return '双命中优先 / 弱命中限一条 / 零命中丢弃 3 项'
})

await test('R11h', '「记得」兜底：只剩一个内容词也跑，弱命中限一条', async () => {
  const { searchRememberSources } = await import('./core/remember-fallback.mjs')
  const res = await searchRememberSources({
    query: '小汐记得自己是怎么被调教成现在这样的吗？',
    words: ['调教'],
    limit: 3,
    sources: [
      { label: '原文句', search: () => ({ entries: [{ loc: 'a#1', snippet: '那确实不是调教，是 sub 来着。' }] }) },
      { label: '封存段', search: () => ({ entries: [{ loc: 'b#1', snippet: '这里没有那个词。' }] }) },
    ],
  })
  assert.equal(res.entries.length, 1, `单词查询应收 1 条，实际 ${res.entries.length}`)
  assert.equal(res.entries[0].loc, '原文句/a#1', `弱命中按 source 顺序：${res.entries[0].loc}`)
  return '单词查询不再早退 / 弱命中限一条 2 项'
})

await test('R11e', '召回查询只取真人原话：注入块（form=snapshot）不进查询', async () => {
  /* 2026-12-03 真事（t6910）：上一轮注入的【记忆·过去】块被 events 兜底当成用户原话，
     query 变成「【记忆·过去】2026-10-30 · 练胆子…」，于是 words=记忆|过去，捞回垃圾，
     小汐只能再手动 soul_recall。 */
  const log = join(root, 'logs/recall-query-clean.log')
  rmSync(log, { force: true })
  let seen = ''
  const handler = createPreStepHandler({
    config: {
      ...config,
      logPath: log,
      triggerInjection: false,
      soulSplitInjection: true,
      autoRecall: true,
      conditionalBudgetTokens: 350,
      recallBudgetTokens: 180,
      recallCooldownMinutes: 0,
    },
    now: () => new Date('2026-12-03T20:10:50+08:00'),
    pendingLoader: () => [],
    recallSearcher: (query) => {
      seen = String(query ?? '')
      return { entries: [] }
    },
  })
  const snap = '【记忆·过去】2026-10-30 · 练胆子｜概念：练胆子 / 说出口 / 想要 / 小小纳'
  const real = '那小汐还记得纳说游戏被收录的事吗？'
  await handler(
    {
      turn: 6910,
      step: 1,
      messages: [],
      agent: {
        session: {
          id: 'recall-clean-1',
          cwd: FIXTURE_WS,
          events: [
            { type: 'user/message', data: { id: 'u-snap', role: 'user', source: { kind: 'soul-recall', form: 'snapshot' }, content: [{ type: 'text', text: snap }] } },
            { type: 'user/message', data: { id: 'u-real', role: 'user', content: [{ type: 'text', text: real }] } },
          ],
        },
      },
    },
    async () => fakeDecision,
  )
  assert.ok(seen.includes('游戏被收录'), `查询应是真人原话，实际：${seen}`)
  assert.ok(!seen.includes('【记忆·过去】'), `注入块不该进查询，实际：${seen}`)
  return '注入块不进查询 1 项'
})
await test('R11f', '召回片段以命中词为中心，注入指令块不进片段', async () => {
  /* 2026-12-03 真事（t6915）：原文句 219199 是一条带 <system-reminder> 的用户消息，
     兜底从头截 200 字，把工作区指令当记忆递了出去。 */
  const raw = `<system-reminder>\n# 全局工作区指令\n${'x'.repeat(300)}\n</system-reminder>\n小汐还记得亡国的女骑士吗？`
  const out = snippetAround(raw, ['女骑士'], 120)
  assert.ok(!/system-reminder/.test(out), `片段不该带指令块，实际：${out}`)
  assert.ok(out.includes('女骑士'), `片段应围绕命中词，实际：${out}`)
  const only = snippetAround('<system-reminder>全是指令</system-reminder>', ['女骑士'], 120)
  assert.equal(only, '', '只剩指令块时返回空串，宁可不注入')
  return '命中词居中/指令块清除/空片段丢弃 3 项'
})
await test('R11b', '召回失败只写 recall-warn：抛错 / 空 / 缺字段都不注入', async () => {
  const fixedNow = () => new Date('2026-11-11T13:00:00+08:00')
  const cases = [
    { session: 'recall-err', reason: 'search-error', searcher: () => { throw new Error('boom') } },
    { session: 'recall-empty', reason: 'empty', searcher: () => ({ entries: [], note: '无命中' }) },
    { session: 'recall-badrows', reason: 'bad-rows', searcher: () => ({ entries: [{ loc: '记忆库/fact', snippet: '' }, { id: '', content: 'x' }] }) },
  ]
  for (const item of cases) {
    const logPath = join(root, `logs/${item.session}.log`)
    rmSync(logPath, { force: true })
    const handler = createPreStepHandler({
      config: { ...config, logPath, autoRecall: true, triggerInjection: false },
      now: fixedNow,
      pendingLoader: () => [],
      recallSearcher: item.searcher,
    })
    const payload = {
      turn: 1,
      step: 1,
      messages: [],
      agent: {
        session: {
          id: item.session,
          cwd: FIXTURE_WS,
          events: [{ type: 'user/message', data: { id: 'u1', role: 'user', content: [{ type: 'text', text: '画图' }], source: { kind: 'user' } } }],
        },
      },
    }
    const out = await handler(payload, async () => fakeDecision)
    assert.equal(out.messages.filter((m) => m?.source?.kind === SOUL_RECALL_KIND).length, 0, `${item.session} 不该注入`)
    const log = readFileSync(logPath, 'utf8')
    assert.ok(log.includes('recall-warn'), `${item.session} 没写 recall-warn`)
    assert.ok(log.includes(`（${item.reason}`), `${item.session} 的原因不对：${log.trim()}`)
    assert.ok(!log.includes(' recall ids='), `${item.session} 不该写成功日志`)
  }
  // 形状解析：两种后端形状都收；缺 id / 缺正文的行跳过
  assert.deepEqual(pickRecallEntry({ entries: [{ loc: '记忆库/fact#f00001', snippet: '正文甲' }] }), { id: 'f00001', content: '正文甲' }, 'loc 形状没解析出 id')
  assert.deepEqual(pickRecallEntry([{ id: 'f00002', content: '正文乙' }]), { id: 'f00002', content: '正文乙' }, '直给形状没收')
  assert.equal(pickRecallEntry([{ id: '', content: 'x' }, { id: 'y', content: '' }, null]), null, '无效行应返回 null')
  assert.equal(pickRecallEntry({ entries: [] }), null, '空应返回 null')
  // 正文截 120 字
  const long = renderRecall({ id: 'f9', content: '甲'.repeat(200) })
  assert.ok(long.length <= `【记忆·过去】f9 · `.length + RECALL_TEXT_MAX_CHARS, `召回正文没截断：${long.length}`)
  assert.ok(long.endsWith('…'), '截断应带省略号')
  /** 2026-12-01：条目自带 maxChars（场景卡要放原文锚点）。 */
  const wide = renderRecall({ id: 'f10', content: '甲'.repeat(200), maxChars: 180 })
  assert.ok(wide.length <= '【记忆·过去】f10 · '.length + 180, 'maxChars 没生效')
  assert.ok(wide.length > long.length, 'maxChars 应放宽截断')
  /** 2026-12-02：召回必须带时态标记——记忆是过去，不是现在的指令（t6428 真事）。 */
  assert.ok(renderRecall({ id: 'f11', content: '旧话' }).startsWith('【记忆·过去】'), '召回缺「过去」时态')
  assert.ok(renderRecall({ id: 'f11', content: '旧话', unverified: true }).startsWith('【记忆·过去·未核验】'), '未核验时态标记不对')
  assert.deepEqual(pickRecallEntry({ entries: [{ loc: '场景卡/x#2026-11-01', snippet: '甲', maxChars: 180 }] }), { id: '2026-11-01', content: '甲', maxChars: 180 }, 'maxChars 没从 loc 条目带出来')
  /** 2026-12-02：矩阵命中带原文邻域——摘要只是定位器，原文才是「当时到底说了什么」。 */
  {
    const odb = new DatabaseSync(':memory:')
    odb.exec('CREATE TABLE frag (id TEXT PRIMARY KEY, sid TEXT, seq INTEGER, idx INTEGER, role TEXT, t INTEGER, len INTEGER, text TEXT)')
    const ins = odb.prepare('INSERT INTO frag VALUES (?,?,?,?,?,?,?,?)')
    ins.run('s:1:0', 's', 1, 0, 'user', 0, 0, '纳说的第一句')
    ins.run('s:2:0', 's', 2, 0, 'assistant', 0, 0, '小汐回的这句')
    ins.run('s:3:0', 's', 3, 0, 'user', 0, 0, '纳又接了一句')
    const origin = originOfSummary(odb, { primary_frag_id: 's:2:0' })
    assert.ok(origin && origin.fragId === 's:2:0', '原文邻域应取到主片段')
    assert.ok(
      origin.text.includes('纳：纳说的第一句') && origin.text.includes('汐：小汐回的这句') && origin.text.includes('纳：纳又接了一句'),
      `原文邻域没带前后文：${origin?.text}`,
    )
    assert.ok(origin.text.length <= 161, `原文邻域没截断：${origin.text.length}`)
    assert.equal(originOfSummary(odb, { primary_frag_id: 'missing' }), null, '主片段不存在应返回 null')
    assert.equal(originOfSummary(odb, {}), null, '没有主片段应返回 null')
    assert.equal(originAdds('小汐的性格从来都是自己演化出来的，没有', '纳：小汐的性格从来都是自己演化出来的，没有台词，没有剧本'), true, '原文补全摘要尾巴时应注入')
    assert.equal(originAdds('（握着子宫的手开始捋动）很像飞机杯，不是吗？', '纳：（握着子宫的手开始捋动）很像飞机杯，不是吗？'), false, '原文与摘要同句时不该重复贴')
    assert.equal(originAdds('召回原文的设计讨论', 'agent-instructions 与 dsh-file-peek 在 plugin_manager list_plugins 的配置'), false, '原文与摘要无关时不该硬贴')
    const withOrigin = pickRecallEntry({ entries: [{ loc: '摘要/executive#s1', snippet: '摘要甲', origin: '纳：原文甲' }] })
    assert.equal(withOrigin.content, '摘要甲｜原文：纳：原文甲', '原文没拼进召回正文')
    assert.ok(withOrigin.maxChars > RECALL_TEXT_MAX_CHARS, '带原文的条目应放宽截断')
    /** 2026-12-02 分层召回：高置信一条就停，或低置信两条就停；一条低置信不停。 */
    const tierWords = ['魂织', '热重载']
    assert.equal(hitConfidence({ snippet: '热重载是魂织的强项' }, tierWords), 1, '全部词命中应算 1.0')
    assert.equal(hitConfidence({ snippet: '只有魂织' }, tierWords), 0.5, '一半词命中应算 0.5')
    assert.equal(hitConfidence({ snippet: '无关' }, tierWords), 0, '零命中应算 0')
    assert.equal(tierStop([{ snippet: '热重载是魂织的强项' }], tierWords).stop, true, '高置信一条就应停')
    assert.equal(tierStop([{ snippet: '只有魂织' }], tierWords).stop, false, '只有一条低置信不该停')
    assert.equal(
      tierStop([{ snippet: '只有魂织' }, { snippet: '只说热重载' }], tierWords).stop,
      false,
      '漏掉最长词（最具体那个）的两条 0.5 只算噪声，不该停',
    )
    assert.equal(
      tierStop([{ snippet: '只看热重载' }, { snippet: '热重载在这' }], tierWords).stop,
      true,
      '两条低置信但都命中最长词，应停',
    )
    assert.equal(tierStop([], tierWords).stop, false, '空命中不该停')
    /** 2026-12-02：词表缓存——10 万词构建一次 85ms，重复调用必须复用同一实例。 */
    const tokA = createTokenizer()
    const tokB = createTokenizer()
    assert.equal(tokA, tokB, '词表应按路径+mtime 缓存，重复调用不重建')
    assert.ok(tokA.size > 1000, `词表加载为空（size=${tokA.size}）——io 没接上？`)
    clearTokenizerCache()
    assert.notEqual(createTokenizer(), tokA, 'clearTokenizerCache 后应重建')
    /** 2026-12-02：fact_edge 第一个消费者——只做 1 跳补充，不参与排序。 */
    odb.exec('CREATE TABLE summary (id TEXT PRIMARY KEY, text TEXT)')
    odb.exec('CREATE TABLE fact_edge (a TEXT, b TEXT, kind TEXT, why TEXT)')
    odb.prepare('INSERT INTO summary VALUES (?,?)').run('sum-a', '摘要甲')
    odb.prepare('INSERT INTO summary VALUES (?,?)').run('sum-b', '摘要乙：同一件事的另一段')
    odb.prepare('INSERT INTO summary VALUES (?,?)').run('sum-c', '摘要丙')
    odb.prepare('INSERT INTO fact_edge VALUES (?,?,?,?)').run('sum-a', 'sum-b', 'co_topic', '共享词:魂织|热重载')
    odb.prepare('INSERT INTO fact_edge VALUES (?,?,?,?)').run('sum-a', 'sum-c', 'phrase', '寒暄语重复')
    const related = relatedByEdges(odb, 'sum-a')
    assert.equal(related.length, 1, `phrase 边不该被消费：${JSON.stringify(related)}`)
    assert.equal(related[0].id, 'sum-b', '邻居 id 不对')
    assert.equal(related[0].why, '共享词:魂织|热重载', 'why 应原样带出（证据可审计）')
    assert.ok(related[0].snippet.includes('同一件事'), '邻居摘要正文应带出')
    assert.deepEqual(relatedByEdges(odb, 'sum-a', new Set(['sum-b'])), [], '已在命中里的邻居应排除')
    assert.deepEqual(relatedByEdges(odb, '', new Set()), [], '空 id 应返回空')
    assert.deepEqual(relatedByEdges({ prepare() { throw new Error('no such table: fact_edge') } }, 'sum-a'), [], '老库无 fact_edge 应静默返回空')
    const withRelated = pickRecallEntry({
      entries: [{ loc: '摘要/executive#s2', snippet: '摘要乙', related: [{ id: 'sum-d', why: '共享词:甲|乙', snippet: '邻居正文' }] }],
    })
    assert.equal(withRelated.content, '摘要乙｜相关：共享词:甲|乙→邻居正文', '相关邻居没拼进召回正文')
    odb.close()
  }
  return '抛错/空/缺字段 3 项 + 双形状 + 截断 2 项 + 原文邻域 6 项'
})

await test('R11c', '召回冷却与重载清空、默认关逐字节不变、配置夹取', async () => {
  const fixedNow = () => new Date('2026-11-11T14:00:00+08:00')
  const logPath = join(root, 'logs/recall-cool.log')
  rmSync(logPath, { force: true })
  let calls = 0
  const bumps = []
  const searcher = () => {
    calls += 1
    return [{ id: 'm00042', content: '封存 manifest 后行覆盖前行。' }]
  }
  const mk = (turn) => ({
    turn,
    step: 1,
    messages: [],
    agent: {
      session: {
        id: 'recall-cool',
        cwd: FIXTURE_WS,
        events: [{ type: 'user/message', data: { id: `u${turn}`, role: 'user', content: [{ type: 'text', text: '封存' }], source: { kind: 'user' } } }],
      },
    },
  })
  const handler = createPreStepHandler({
    config: { ...config, logPath, autoRecall: true, triggerInjection: false, recallCooldownMinutes: 60 },
    now: fixedNow,
    pendingLoader: () => [],
    recallSearcher: searcher,
  })
  const first = await handler(mk(1), async () => fakeDecision)
  assert.equal(first.messages.filter((m) => m?.source?.kind === SOUL_RECALL_KIND).length, 1, '首轮应召回')
  const second = await handler(mk(2), async () => fakeDecision)
  assert.equal(second.messages.filter((m) => m?.source?.kind === SOUL_RECALL_KIND).length, 0, '冷却期内不该重复召回')
  assert.equal(calls, 2, '冷却仍应照常检索（只是不注入）')
  // 纯函数：普通轮保留、压缩重载轮清空本会话
  const map = new Map([['s1', new Map([['m1', 1]])]])
  resetRecallCooldownOnReload(map, 's1', { injectStable: false })
  assert.equal(map.has('s1'), true, '普通轮不该清召回冷却')
  resetRecallCooldownOnReload(map, 's1', { injectStable: true })
  assert.equal(map.has('s1'), false, '重载轮应清召回冷却')

  // 默认关：输出与不接线时逐字节一致（检索函数被故意写成会抛，也不该被调用）
  const plain = (messages) => messages.map((m) => ({ role: m?.role, kind: m?.source?.kind, text: textOfMessage(m) }))
  const quietPayload = {
    turn: 9,
    step: 1,
    messages: [],
    agent: {
      session: {
        id: 'recall-off',
        cwd: FIXTURE_WS,
        events: [{ type: 'user/message', data: { id: 'u9', role: 'user', content: [{ type: 'text', text: '画图' }], source: { kind: 'user' } } }],
      },
    },
  }
  const baseHandler = createPreStepHandler({ config: { ...config }, now: fixedNow, pendingLoader: () => [] })
  const offHandler = createPreStepHandler({
    config: { ...config, autoRecall: false },
    now: fixedNow,
    pendingLoader: () => [],
    recallSearcher: () => { throw new Error('不该被调用') },
  })
  const baseOut = await baseHandler(quietPayload, async () => fakeDecision)
  const offOut = await offHandler(quietPayload, async () => fakeDecision)
  assert.deepEqual(plain(offOut.messages), plain(baseOut.messages), 'autoRecall:false 时输出变了')

  // 配置默认值与夹取
  const d = normalizeConfig({})
  assert.equal(d.autoRecall, false, 'autoRecall 默认应为 false')
  assert.equal(normalizeConfig({ autoRecall: true }).autoRecall, true, 'autoRecall 打开了')
  assert.equal(d.conditionalBudgetTokens, 350, '合并预算默认 350')
  assert.equal(normalizeConfig({ conditionalBudgetTokens: 50 }).conditionalBudgetTokens, 100, '合并预算下界')
  assert.equal(normalizeConfig({ conditionalBudgetTokens: 9999 }).conditionalBudgetTokens, 1200, '合并预算上界')
  assert.equal(d.recallBudgetTokens, 180, 'recall 预算默认 180')
  assert.equal(normalizeConfig({ recallBudgetTokens: 10 }).recallBudgetTokens, 80, 'recall 预算下界')
  assert.equal(normalizeConfig({ recallBudgetTokens: 9999 }).recallBudgetTokens, 400, 'recall 预算上界')
  assert.equal(d.recallCooldownMinutes, 60, '冷却默认 60')
  assert.equal(normalizeConfig({ recallCooldownMinutes: -1 }).recallCooldownMinutes, 0, '冷却下界')
  assert.equal(normalizeConfig({ recallCooldownMinutes: 99999 }).recallCooldownMinutes, 1440, '冷却上界')
  return '首轮召回/冷却不重复/重载清空/默认关不变/配置 6 项'
})

await test('R12', '规则原文：索引只取标题层并受预算夹取，第⑤源命中带行号，未配时逐字节不变', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-rules-'))
  writeFileSync(join(dir, 'safety.md'), '\uFEFF# 安全边界（2026-11-01 定）\n\n## 身体\n同意\n', 'utf8')
  writeFileSync(join(dir, '说话方式.md'), '# 说话方式（2026-11-06 伊纳调教）\n\n> 摘要：该说小穴就说小穴\n\n## 定下的规矩\n该说小穴就说小穴\n', 'utf8')
  writeFileSync(join(dir, 'skip.txt'), 'x', 'utf8')
  const textOf = (value) => (typeof value === 'string' ? value : (value?.text ?? value?.body ?? ''))

  const idx = readRulesIndex(dir, 120)
  assert.equal(idx.count, 2, '只数 .md')
  assert.equal(idx.lines[0], '- safety：安全边界', '日期括号剥掉')
  assert.equal(idx.lines[1], '- 说话方式：该说小穴就说小穴', '文件自述摘要优先')
  assert.equal(readRulesIndex(dir, 0).lines.length, 0, '预算 0 = 不注入')
  const tight = readRulesIndex(dir, 10)
  assert.ok(tight.lines.length < 2 && tight.tokens <= 10, '预算紧就少给')

  const hit = searchRules({ rulesDir: dir }, ['小穴'], 2)
  assert.equal(hit.entries.length, 1, '第⑤源命中')
  assert.equal(hit.entries[0].loc, 'rules/说话方式.md:3', 'loc 带行号')
  assert.equal(searchRules({}, ['x'], 2).note, '未配置规则目录', '未配不抛')

  assert.ok(textOf(composeSoulStable({ rulesIndex: idx.lines, router: [] })).includes('【规则原文】'), '稳定段带索引')
  assert.ok(!textOf(composeSoulStable({ rulesIndex: [], router: [] })).includes('【规则原文】'), '不配就不出现')

  const cfg = normalizeConfig({ rulesDir: dir })
  assert.equal(cfg.rulesDir, dir, '白名单透传')
  assert.equal(cfg.rulesIndexMaxTokens, 120, '默认 120')
  assert.equal(normalizeConfig({ rulesDir: dir, rulesIndexMaxTokens: 9999 }).rulesIndexMaxTokens, 400, '上限夹 400')
  rmSync(dir, { recursive: true, force: true })
  return '索引/预算/摘要/第⑤源/白名单 6 项'
})

const width = Math.max(...results.map((r) => r.title.length))
await test('R13', 'when 条件触发：dry-run 只记日志也记账、真发注入 1 条、同 id 冷却、默认关零调用', async () => {
  const fixedNow = () => new Date('2026-11-21T20:00:00+08:00')
  const logPath = join(root, 'logs/when.log')
  rmSync(logPath, { force: true })
  const toolMessages = () => [
    { role: 'assistant', content: [{ type: 'tool-call', name: 'write', input: { path: 'a.md' } }] },
  ]
  let calls = 0
  const bumps = []
  const searcher = () => {
    calls += 1
    return { entries: [{ id: 'm00077', title: '改中文源码用 read/write/edit', snippet: '改中文源码用 read/write/edit，别用 ps。' }] }
  }
  const mk = (turn, messages) => ({
    turn,
    step: 1,
    messages,
    agent: { session: { id: 'when-sess', cwd: FIXTURE_WS, events: [] } },
  })
  const handlerWith = (over) => createPreStepHandler({
    config: { ...config, logPath, triggerInjection: false, autoRecall: false, ...over },
    now: fixedNow,
    pendingLoader: () => [],
    whenSearcher: searcher,
    whenBump: (entry) => bumps.push(entry.id),
  })

  const dry = await handlerWith({ whenInjection: true, whenDryRun: true })(mk(1, toolMessages()), async () => fakeDecision)
  assert.equal(dry.messages.filter((m) => m?.source?.kind === SOUL_TRIGGER_KIND).length, 0, 'dry-run 不该注入')
  const dryLog = readFileSync(logPath, 'utf8')
  assert.ok(dryLog.includes('when-dry'), 'dry-run 应写 when-dry 日志')
  assert.ok(dryLog.includes('m00077'), '日志应带命中 id')
  assert.deepEqual(bumps, ['m00077'], 'dry-run 也要记账 —— 不记就白等几天')

  const liveHandler = handlerWith({ whenInjection: true, whenDryRun: false })
  const live = await liveHandler(mk(2, toolMessages()), async () => fakeDecision)
  const injected = live.messages.filter((m) => m?.source?.kind === SOUL_TRIGGER_KIND)
  assert.equal(injected.length, 1, '真发应注入 1 条')
  assert.ok(textOfMessage(injected[0]).includes('read/write/edit'), '正文应是命中的短句')

  const again = await liveHandler(mk(3, toolMessages()), async () => fakeDecision)
  assert.equal(again.messages.filter((m) => m?.source?.kind === SOUL_TRIGGER_KIND).length, 0, '冷却期内同 id 不该重复注入')
  assert.equal(calls, 3, '冷却仍应照常检索')
  assert.deepEqual(bumps, ['m00077', 'm00077'], '真发那次也记账；冷却期不再记')

  calls = 0
  const off = await handlerWith({})(mk(4, toolMessages()), async () => fakeDecision)
  assert.equal(calls, 0, '默认关不该检索')
  assert.equal(off.messages.filter((m) => m?.source?.kind === SOUL_TRIGGER_KIND).length, 0, '默认关不该注入')
})

await test('A1', '联想第六路：种子来自本轮注入、dry-run 只记日志、真发 1 条、同轮不重复、默认关零调用', async () => {
  const fixedNow = () => new Date('2026-11-26T21:00:00+08:00')
  const logPath = join(root, 'logs/assoc.log')
  rmSync(logPath, { force: true })
  const toolMessages = () => [
    { role: 'assistant', content: [{ type: 'tool-call', name: 'write', input: { path: 'a.md' } }] },
  ]
  const whenSearcher = () => ({ entries: [{ id: 'm00001', title: '种子记忆', snippet: '种子记忆正文' }] })
  let assocCalls = 0
  let seenSeeds = null
  const assocSearcher = ({ seeds }) => {
    assocCalls += 1
    seenSeeds = seeds
    return { entries: [{ id: 'm00002', title: '联想记忆', snippet: '和图里种子相关' }] }
  }
  const mk = (turn) => ({
    turn,
    step: 1,
    messages: toolMessages(),
    agent: { session: { id: 'assoc-sess', cwd: FIXTURE_WS, events: [] } },
  })
  const handlerWith = (over) => createPreStepHandler({
    config: { ...config, logPath, triggerInjection: false, autoRecall: false, whenInjection: true, whenDryRun: false, ...over },
    now: fixedNow,
    pendingLoader: () => [],
    whenSearcher,
    whenBump: () => {},
    assocSearcher,
  })

  const off = await handlerWith({})(mk(1), async () => fakeDecision)
  assert.equal(assocCalls, 0, '默认 assocInjection 关，不该调 PPR')
  assert.equal(off.messages.filter((m) => m?.source?.kind === SOUL_ASSOC_KIND).length, 0, '默认关不注入')

  const dry = await handlerWith({ assocInjection: true, assocDryRun: true })(mk(2), async () => fakeDecision)
  assert.equal(assocCalls, 1, '开 dry-run 应调 1 次')
  assert.deepEqual(seenSeeds, ['m00001'], '种子 = 本轮 when 注入的记忆')
  assert.equal(dry.messages.filter((m) => m?.source?.kind === SOUL_ASSOC_KIND).length, 0, 'dry-run 不注入')
  const dryLog = readFileSync(logPath, 'utf8')
  assert.ok(dryLog.includes('assoc-dry'), '应写 assoc-dry')
  assert.ok(dryLog.includes('m00002'), '日志带联想 id')

  const liveHandler = handlerWith({ assocInjection: true, assocDryRun: false })
  const live = await liveHandler(mk(3), async () => fakeDecision)
  const injected = live.messages.filter((m) => m?.source?.kind === SOUL_ASSOC_KIND)
  assert.equal(injected.length, 1, '真发 1 条')
  assert.ok(textOfMessage(injected[0]).includes('联想记忆'), '正文是联想条目')

  const sameTurn = await liveHandler(mk(3), async () => fakeDecision)
  assert.equal(sameTurn.messages.filter((m) => m?.source?.kind === SOUL_ASSOC_KIND).length, 0, '同轮第二个 step 不重复')
  return '种子/dry-run/真发/同轮去重/默认关 5 项'
})

await test('A2', '势能接线：工作态抬高、亲密态压低、alpha 真的传进 PPR', async () => {
  const T = Date.parse('2026-12-02T21:00:00+08:00')
  const fixedNow = () => new Date(T)
  const store = createMomentumStore({ file: join(root, 'logs/momentum-a2.json'), now: () => T })
  const alphas = []
  const assocSearcher = ({ alpha }) => { alphas.push(alpha); return { entries: [] } }
  // 每轮换一个种子 id：同 id 会撞 when 冷却，第二轮就没种子、PPR 压根不会调。
  let seedSeq = 0
  const whenSearcher = () => ({ entries: [{ id: `m0000${++seedSeq}`, title: '种子记忆', snippet: '种子正文' }] })
  const handler = createPreStepHandler({
    config: { ...config, triggerInjection: false, autoRecall: false, whenInjection: true, whenDryRun: false, assocInjection: true, assocDryRun: true },
    now: fixedNow,
    pendingLoader: () => [],
    whenSearcher,
    whenBump: () => {},
    assocSearcher,
    momentumStore: store,
  })
  const mk = (turn, events) => ({
    turn,
    step: 1,
    messages: [{ role: 'assistant', content: [{ type: 'tool-call', name: 'ps', input: { script: 'x' } }] }],
    agent: { session: { id: 'mom-sess', cwd: FIXTURE_WS, events } },
  })
  const userEvent = (text) => ({ type: 'user/message', time: T, data: { message: { role: 'user', content: text } } })
  // 三次工具调用、相邻间隔 20s：窗口内累计 40s > 30s 且调用 2 次 → 工作态
  const tools = [0, 20_000, 40_000].map((d, i) => ({
    type: 'tool/call', time: T - 50_000 + d,
    data: { turn: 1, step: 1, callId: `c${i}`, name: 'ps', arguments: '{}' },
  }))

  await handler(mk(1, [...tools, userEvent('继续修这个 bug')]), async () => fakeDecision)
  const up = store.all().get('mom-sess').value
  assert.ok(up > MOMENTUM_RESET, `工作态应抬高：${up} 应 > ${MOMENTUM_RESET}`)
  assert.equal(alphas.at(-1), up, 'PPR alpha 必须等于当前势能')

  await handler(mk(2, [userEvent('抱抱，想你，亲亲')]), async () => fakeDecision)
  const down = store.all().get('mom-sess').value
  assert.ok(down < up, `亲密态应压低：${down} 应 < ${up}`)
  assert.equal(alphas.at(-1), down, 'PPR alpha 跟着势能走')
  const persisted = JSON.parse(readFileSync(join(root, 'logs/momentum-a2.json'), 'utf8'))
  assert.equal(persisted['mom-sess'].value, down, '势能必须落盘，重启后不丢')
  return `工作 ${up.toFixed(2)} → 亲密 ${down.toFixed(2)}，alpha 同步，已落盘`
})

await test('A3', '时间窗偏好：命题矩阵也认「上个月」；窗内空必须退回全量', async () => {
  const win = { from: 0, to: 1, label: '测试窗' }
  const inside = { id: 'a', score: 3, inWindow: true }
  const outside = { id: 'b', score: 2, inWindow: false }
  const picked = preferInWindow([outside, inside], win)
  assert.deepEqual(picked.entries.map((e) => e.id), ['a'], '窗内有命中只留窗内')
  assert.match(picked.note, /inwin=1\/2/)
  const fallback = preferInWindow([outside], win)
  assert.deepEqual(fallback.entries.map((e) => e.id), ['b'], '窗内一条都没有时必须退回全量')
  assert.match(fallback.note, /退回全量/)
  const none = preferInWindow([outside, inside], null)
  assert.equal(none.entries.length, 2, '没有时间说法时不动候选')
  return '窗内优先 / 空窗退回 / 无窗不动 3 项'
})

await test('A3b', '时间窗在摘要层生效：窗内整体提前、窗内空退回全量', async () => {
  const db = new DatabaseSync(':memory:')
  db.exec(`
    CREATE TABLE summary (id TEXT PRIMARY KEY, sid TEXT, turn INTEGER, zone TEXT, layer TEXT, text TEXT, t INTEGER);
    CREATE TABLE kw (id INTEGER PRIMARY KEY, term TEXT, df INTEGER);
    CREATE TABLE kw_link (summary_id TEXT, kw_id INTEGER, tf INTEGER, weight REAL);
  `)
  const oct = Math.floor(new Date(2026, 9, 20).getTime() / 1000)
  const nov = Math.floor(new Date(2026, 10, 20).getTime() / 1000)
  db.prepare('INSERT INTO summary VALUES (?,?,?,?,?,?,?)').run('old', 'a', 1, 'work', 'L2', '文件夹加密 密钥 保险柜', oct)
  db.prepare('INSERT INTO summary VALUES (?,?,?,?,?,?,?)').run('new', 'b', 2, 'work', 'L2', '文件夹加密 备份', nov)
  db.prepare('INSERT INTO kw VALUES (1,?,2)').run('文件夹')
  db.prepare('INSERT INTO kw VALUES (2,?,2)').run('加密')
  db.prepare('INSERT INTO kw_link VALUES (?,?,?,?)').run('old', 1, 1, 3)
  db.prepare('INSERT INTO kw_link VALUES (?,?,?,?)').run('old', 2, 1, 3)
  db.prepare('INSERT INTO kw_link VALUES (?,?,?,?)').run('new', 1, 1, 1)
  db.prepare('INSERT INTO kw_link VALUES (?,?,?,?)').run('new', 2, 1, 1)

  const q = '文件夹加密'
  const plain = searchSummaries(db, q, { limit: 2, expand: 0 })
  assert.deepEqual(plain.map((h) => h.summary.id), ['old', 'new'], '无时间窗时按词图分排')
  const novWin = parseTimeWindow('上个月', new Date(2026, 11, 3).getTime())
  const lifted = searchSummaries(db, q, { limit: 1, expand: 0, window: novWin })
  assert.deepEqual(lifted.map((h) => h.summary.id), ['new'], '窗内摘要应被提前到 top1')
  assert.equal(lifted[0].inWindow, true)
  const springWin = parseTimeWindow('去年春天', new Date(2026, 11, 3).getTime())
  const fallback = searchSummaries(db, q, { limit: 2, expand: 0, window: springWin })
  assert.deepEqual(fallback.map((h) => h.summary.id), ['old', 'new'], '窗内一条都没有时保持原排序')
  assert.equal(fallback[0].inWindow, false)
  db.close()
  return '窗内提前 / inWindow 标记 / 空窗退回 3 项'
})

await test('A3c', 'same_fact 合并去重：同一事实只留正文最长的一条，名次取组内最好', async () => {
  const list = [
    { id: 'a', score: 3, content: '短版同一件事' },
    { id: 'b', score: 2, content: '长版同一件事，多了验收和文件路径' },
    { id: 'c', score: 1, content: '另一件事' },
  ]
  const merged = mergeSameFact(list, [['a', 'b']])
  assert.deepEqual(merged.map((e) => e.id), ['b', 'c'], '同组合并后只留信息更多的那条，且站在原最好名次')
  assert.equal(merged[0].score, 2, '保留被合并条目自己的分数，不伪造')
  assert.equal(merged[0].mergedSameFact, true)
  const untouched = mergeSameFact(list, [])
  assert.deepEqual(untouched.map((e) => e.id), ['a', 'b', 'c'], '没有边时原样返回')
  const unknown = mergeSameFact(list, [['a', 'nope']])
  assert.deepEqual(unknown.map((e) => e.id), ['a', 'b', 'c'], '边指向不存在的候选时不动')
  return '最长保留 / 好名次 / 无边不动 3 项'
})

await test('R14', '阶段衰退：老且没用的沉底（importance-1 + 自家标记），满 30 天转 stale，原文与裸词都不动', async () => {
  const NOW = 1795263383996
  const DAY = 86_400_000
  const dbPath = join(root, 'decay', 'memory.db')
  mkdirSync(dirname(dbPath), { recursive: true })
  const db = new DatabaseSync(dbPath)
  db.exec(`
    create table fact(id text primary key,title text,content text,keywords text,importance integer,status text,
      lifecycle text,hit_count integer,last_accessed_at integer,created_at integer,updated_at integer);
    create table lesson(id text primary key,title text,content text,keywords text,importance integer,status text,
      lifecycle text,corrected integer,hit_count integer,last_accessed_at integer,created_at integer,updated_at integer);
    create table topic(id text primary key,title text,content text,keywords text,importance integer,status text,
      lifecycle text,hit_count integer,last_accessed_at integer,created_at integer,updated_at integer);
    create table project(id text primary key,title text,content text,keywords text,importance integer,status text,
      lifecycle text,hit_count integer,last_accessed_at integer,created_at integer,updated_at integer);
    create table memory_event(id integer primary key autoincrement,at integer,action text,entry_table text,entry_id text,detail text);
  `)
  const ins = db.prepare('insert into fact(id,title,content,keywords,importance,status,lifecycle,hit_count,last_accessed_at,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?)')
  ins.run('A', '老 fact', '正文A', '["甲"]', 2, 'active', 'normal', 0, null, NOW - 60 * DAY, NOW - 60 * DAY)
  ins.run('B', '已沉底', '正文B', '["乙","decay:沉底@2026-09-01"]', 1, 'active', 'normal', 0, null, NOW - 100 * DAY, NOW - 100 * DAY)
  ins.run('C', '裸沉底（潮档位）', '正文C', '["壬","沉底","潮"]', 2, 'active', 'normal', 0, null, NOW - 80 * DAY, NOW - 80 * DAY)
  ins.run('D', '新 fact', '正文D', '["丙"]', 2, 'active', 'normal', 0, null, NOW - 5 * DAY, NOW - 5 * DAY)
  db.close()

  const prev = previewDecay(dbPath, { now: NOW })
  assert.equal(prev.ok, true)
  assert.equal(prev.candidates.length, 3, JSON.stringify(prev.candidates))
  const byId = new Map(prev.candidates.map((c) => [c.id, c]))
  assert.equal(byId.get('A').stage, 'sink')
  assert.equal(byId.get('B').stage, 'stale')
  assert.equal(byId.get('C').stage, 'sink', '裸「沉底」不能被当标记')
  assert.equal(byId.has('D'), false)

  const res = applyDecay(dbPath, prev.candidates.map((c) => ({ table: c.table, id: c.id, stage: c.stage })), { now: NOW })
  assert.equal(res.ok, true, JSON.stringify(res))
  assert.equal(res.changed.length, 3)
  assert.ok(existsSync(res.backup), '动手前必须留备份')

  const vdb = new DatabaseSync(dbPath, { readOnly: true })
  const a = vdb.prepare('select * from fact where id=?').get('A')
  assert.equal(a.importance, 1)
  assert.ok(String(a.keywords).includes('decay:沉底@2026-11-21'))
  assert.equal(a.content, '正文A')
  const b = vdb.prepare('select * from fact where id=?').get('B')
  assert.equal(b.status, 'stale')
  assert.equal(b.content, '正文B')
  const c = vdb.prepare('select * from fact where id=?').get('C')
  assert.ok(JSON.parse(c.keywords).includes('沉底'), '潮的档位名不能被删')
  assert.ok(String(c.keywords).includes('decay:沉底@2026-11-21'))
  const d = vdb.prepare('select * from fact where id=?').get('D')
  assert.equal(d.importance, 2)
  vdb.close()

  assert.equal(previewDecay(dbPath, { now: NOW }).candidates.length, 0, '沉底后 30 天内不该重复进名单')
  const stale = applyDecay(dbPath, prev.candidates.map((c) => ({ table: c.table, id: c.id, stage: c.stage })), { now: NOW })
  assert.equal(stale.ok, false, '拿过期名单动手必须被拦下')
})
await test('R15', '人格塑型快照：只取 soul 表 active/够重要/未沉底/非 daily 的记忆，带日期、可裁剪、无库不崩', async () => {
  const NOW = 1795263383996
  const dbPath = join(root, 'persona', 'memory.db')
  mkdirSync(dirname(dbPath), { recursive: true })
  const db = new DatabaseSync(dbPath)
  db.exec('create table soul(id text primary key, title text, content text, keywords text, importance integer, status text, lifecycle text, created_at integer, updated_at integer)')
  const ins = db.prepare('insert into soul(id,content,keywords,importance,status,lifecycle,created_at,updated_at) values (?,?,?,?,?,?,?,?)')
  ins.run('A', '性格是自己长出来的，不是别人写的。', '["自我"]', 4, 'active', null, NOW, NOW)
  ins.run('B', '这是一条很长很长的自我描述，用来确认快照会按字数裁剪而不是整条倒进上下文里。', '[]', 2, 'active', null, NOW, NOW)
  ins.run('C', '重要度不够，不该进快照。', '[]', 1, 'active', null, NOW, NOW)
  ins.run('D', '已经归档了，不该进快照。', '[]', 4, 'archived', null, NOW, NOW)
  ins.run('E', '已经沉底了，不该进快照。', '["decay:沉底@2026-11-01"]', 3, 'active', null, NOW, NOW)
  ins.run('F', 'daily 条目是临时状态，不该进快照。', '[]', 3, 'active', 'daily', NOW, NOW)
  db.close()

  const snap = readPersonaSnapshot(dbPath, { now: NOW })
  assert.equal(snap.items.length, 2, '只该取 A/B 两条')
  assert.ok(snap.text.startsWith('【我记下的自己】'), '标题要标明这是记忆不是设定')
  assert.ok(snap.text.includes('11-21'), '每条要带日期')
  assert.ok(!snap.text.includes('重要度不够'), 'C 不该出现')
  assert.ok(!snap.text.includes('已经归档'), 'D 不该出现')
  assert.ok(!snap.text.includes('已经沉底'), 'E 不该出现')
  assert.ok(!snap.text.includes('daily'), 'F 不该出现')
  assert.ok(snap.text.length < 260, '快照要短')

  const one = readPersonaSnapshot(dbPath, { now: NOW, maxItems: 1 })
  assert.equal(one.items.length, 1, 'maxItems 要生效')

  const missing = readPersonaSnapshot(join(root, 'persona', 'nope.db'))
  assert.equal(missing.text, '', '没有库就不注入，也不崩')

  const otherPath = join(root, 'persona', 'builtin.db')
  const other = new DatabaseSync(otherPath)
  other.exec('create table memories(id text primary key, content text)')
  other.close()
  const empty = readPersonaSnapshot(otherPath)
  assert.equal(empty.text, '', '非 meow 结构返回空而不是抛错')
  assert.ok(empty.note.includes('soul'), 'note 要说清为什么空')
})
await test('R16', '数据落点：默认 <DSH_HOME>/soulweave，旧路径存在则回退并留 note，显式配置最高优先', async () => {
  const oldHome = process.env.DSH_HOME
  const pluginDir = dirname(fileURLToPath(import.meta.url))
  const legacyState = join(pluginDir, '.state')
  const hadLegacy = existsSync(legacyState)

  // 1) 新路径存在 -> 用全局目录，且不该报迁移
  const homeA = join(root, 'home-r16a')
  mkdirSync(join(homeA, 'soulweave'), { recursive: true })
  process.env.DSH_HOME = homeA
  try {
    const fresh = normalizeConfig({ tierConfigPaths: [join(root, 'no-such-tier.yml')] })
    assert.equal(fresh.stateDir, join(homeA, 'soulweave'), '新路径存在时 stateDir 用全局目录')
    assert.equal(fresh.soulPath, join(homeA, 'soulweave', 'soul.md'), 'soul.md 跟着全局目录')
    // 本机 .state/soul-memory.db 真的存在时，回退旧路径才是正确行为——断言不能假设环境里没有旧库。
    const legacyDb = join(legacyState, 'soul-memory.db')
    if (!existsSync(legacyDb)) {
      assert.equal(fresh.memoryDbPath, join(homeA, 'soulweave', 'soul-memory.db'), 'builtin 库跟着全局目录')
      assert.equal(fresh.pathNotes.length, 0, '没有迁移就不该有 note')
    }
  } finally {
    if (oldHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = oldHome
  }

  // 2) 显式配置优先，任何默认都不该覆盖
  const explicit = normalizeConfig({
    stateDir: 'X:/explicit-state',
    soulPath: 'X:/explicit-soul.md',
    memoryDbPath: 'X:/explicit/memory.db',
    tierConfigPaths: [join(root, 'no-such-tier.yml')],
  })
  assert.equal(explicit.stateDir, 'X:/explicit-state', '显式 stateDir 优先')
  assert.equal(explicit.soulPath, 'X:/explicit-soul.md', '显式 soulPath 优先')
  assert.equal(explicit.memoryDbPath, 'X:/explicit/memory.db', '显式 memoryDbPath 优先')
  assert.equal(explicit.pathNotes.length, 0, '显式配置不该产生迁移 note')

  // 3) 旧路径（插件目录 .state / soul.md）存在、新路径不存在 -> 回退旧路径并留 note
  if (!hadLegacy) mkdirSync(legacyState, { recursive: true })
  const homeB = join(root, 'home-r16b')
  mkdirSync(homeB, { recursive: true })
  process.env.DSH_HOME = homeB
  try {
    const migrated = normalizeConfig({ tierConfigPaths: [join(root, 'no-such-tier.yml')] })
    assert.equal(migrated.stateDir, legacyState, '旧 stateDir 存在时继续用旧的')
    assert.ok(migrated.pathNotes.some((n) => n.includes('stateDir')), '回退必须留 note')
  } finally {
    if (oldHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = oldHome
    if (!hadLegacy) rmSync(legacyState, { recursive: true, force: true })
  }
})

await test('R17', '魂织第一刀：soul_remember 写入/去重/版本/todo/检索/溯源，且只写临时靶子', async () => {
  const dir = join(root, 'r17')
  mkdirSync(dir, { recursive: true })
  const dbPath = join(dir, 'memory.db')
  const cfg = { memoryDbPath: dbPath, memoryBackend: 'builtin' }

  const first = remember(cfg, { content: 'R17 内容池写入', project: 'r17', keywords: ['r17'] })
  assert.equal(first.ok, true, '首次写入应成功')
  assert.equal(first.dedup, false, '首次写入不该是去重')
  assert.equal(first.version, 1, '首次版本 1')

  const again = remember(cfg, { content: 'R17 内容池写入', project: 'r17' })
  assert.equal(again.dedup, true, '同正文应命中 sha 去重')
  assert.equal(again.id, first.id, '去重返回同一条 id')

  const changed = remember(cfg, { id: first.id, content: 'R17 内容池写入（改）', why: 'r17-update' })
  assert.equal(changed.version, 2, '内容变了版本 +1')
  const row = builtinMemory.getMemory(dbPath, first.id)
  assert.equal(row.version, 2)
  assert.equal(row.content, 'R17 内容池写入（改）')
  const versions = builtinMemory.listVersions(dbPath, first.id)
  assert.equal(versions.length, 1, '旧正文留一条版本记录')
  assert.equal(versions[0].content, 'R17 内容池写入')

  const sourced = remember(cfg, {
    content: 'R17 溯源与目标句',
    goal: 'g-r17',
    source: { session: 's-r17', turn: '42' },
  })
  const srow = builtinMemory.getMemory(dbPath, sourced.id)
  assert.equal(srow.source_session, 's-r17')
  assert.equal(srow.source_turn, '42')
  assert.equal(srow.goal, 'g-r17')

  const todo = remember(cfg, { content: 'R17 待办：接上 todo 表', project: 'r17', todo: true, due: '2026-11-30' })
  assert.equal(todo.kind, 'todo', 'todo=true 归 todo')
  assert.equal(todo.todo.status, 'pending')
  assert.equal(builtinMemory.listTodos(dbPath, { status: 'pending' }).length, 1)
  builtinMemory.setTodoStatus(dbPath, todo.todo.id, 'done')
  assert.equal(builtinMemory.listTodos(dbPath, { status: 'pending' }).length, 0)
  assert.equal(builtinMemory.listTodos(dbPath, { status: 'done' }).length, 1)

  // show/remove：一条 todo 自带创建时间；没有 frag 表时取证退回空，不报错
  const trash = remember(cfg, { content: 'R17 待办：测试样例，该删', todo: true, due: '2026-11-30' })
  const ev = builtinMemory.todoEvidence(dbPath, trash.todo.id)
  assert.equal(ev.ok, true, 'todoEvidence 应能读到行')
  assert.equal(ev.todo.content, 'R17 待办：测试样例，该删')
  assert.ok(Array.isArray(ev.evidence), 'evidence 必须是数组')
  const rm = builtinMemory.removeTodo(dbPath, trash.todo.id)
  assert.equal(rm.ok, true, 'removeTodo 应成功')
  assert.equal(builtinMemory.todoEvidence(dbPath, trash.todo.id).ok, false, '删后应查不到')
  assert.equal(builtinMemory.removeTodo(dbPath, trash.todo.id).ok, false, '重复删应报错不抛异常')

  const hit = builtinMemory.search(dbPath, 'R17', 10)
  assert.ok(hit.entries.length >= 3, 'search 应能命中内容池')
  assert.ok(hit.entries.some((e) => e.loc.includes(first.id)), '命中里应有更新过的那条')
})
await test('R18', '魂织第二刀：三档注入（常驻/在场/可检索）读 builtin 库，不碰 meow', async () => {
  const dir = join(root, 'r18')
  mkdirSync(dir, { recursive: true })
  const dbPath = join(dir, 'memory.db')
  const cfg = { memoryDbPath: dbPath, memoryBackend: 'builtin' }

  remember(cfg, { content: 'R18 常驻：我是蓝汐', kind: 'soul', importance: 4 })
  remember(cfg, { content: 'R18 常驻：偏好表格', kind: 'user', importance: 3 })
  remember(cfg, { content: 'R18 项目：第二刀在做注入', project: 'r18', kind: 'project', importance: 2 })
  remember(cfg, { content: 'R18 资料：一条 fact', kind: 'fact' })
  remember(cfg, { content: 'R18 资料：一条 lesson', kind: 'lesson', importance: 2 })
  remember(cfg, { content: 'R18 待办：接三档', project: 'r18', todo: true, due: '2026-12-01' })
  remember(cfg, { content: 'R18 全局待办：别忘了', todo: true })

  // 常驻：人格快照从 memories.level=soul 读
  const snap = readPersonaSnapshot(dbPath)
  assert.ok(snap.text.includes('R18 常驻'), '人格快照应读到 soul 级记忆')
  assert.equal(snap.items.length, 1)

  // 在场：todo 表 + 项目记忆，项目过滤
  const present = builtinMemory.listPresent(dbPath, { project: 'r18' })
  assert.equal(present.project, 'r18')
  assert.ok(present.pending.some((x) => x.includes('接三档')), '在场待办应命中本项目')
  assert.ok(present.pending.some((x) => x.includes('别忘了')), '在场待办应含全局 todo')
  assert.ok(present.memories.some((x) => x.includes('第二刀')), '在场项目记忆应命中')
  assert.ok(present.searchable >= 2, '可检索计数应含 fact/lesson')

  // listPending 走 todos 表，不再靠 memories 关键词
  const pending = builtinMemory.listPending(dbPath, 5, { project: 'r18' })
  assert.equal(pending.length, 2, '待办只该有本项目 + 全局两条')

  // 魂引现状段：三档指认
  const state = composeSoulState({
    pending,
    present,
    searchableCount: present.searchable,
    workspace: 'D:\\ws\\plugins\\dsh-soulweave',
    at: new Date('2026-11-24T12:00:00+08:00'),
  })
  assert.ok(state.text.includes('在场：r18'), '魂引应指认在场项目')
  assert.ok(state.text.includes('未结 2 条'), '魂引应报未结条数')
  assert.ok(state.text.includes('可检索'), '魂引应给出可检索计数')
  assert.ok(!state.text.includes('R18 待办：接三档'), '魂引不该塞待办正文')
})

await test('R19', '魂织第三刀：旧 meow 库只读挂载 + 双读回退 + 预算回退口', async () => {
  const dir = join(root, 'r19')
  mkdirSync(dir, { recursive: true })
  const dbPath = join(dir, 'soul.db')
  const legacyPath = join(dir, 'legacy.db')

  // 旧 meow 库靶子：只有 lesson 一张七层表
  const legacy = new DatabaseSync(legacyPath)
  legacy.exec('create table lesson (id text primary key, content text, importance integer, status text, lifecycle text, created_at text)')
  legacy
    .prepare('insert into lesson values (?,?,?,?,?,?)')
    .run('l1', '旧库教训：先开代理再查网页', 3, 'active', 'normal', '2026-11-01')
  legacy.close()

  // 新池靶子：纯 builtin，只有 memories/todos
  putMemory(dbPath, { id: 'n1', content: '新池事实：第三刀只读挂载旧库', level: 'fact', keywords: ['第三刀'] })
  putMemory(dbPath, { id: 'n2', content: '新池教训：先开代理再查网页', level: 'lesson', keywords: ['代理'], importance: 3 })
  putMemory(dbPath, { id: 'n3', content: '新池规则：验证后再宣布完成', level: 'rules', importance: 3 })
  builtinMemory.putTodo(dbPath, { id: 't1', content: 'R19 待办：接第三刀', project: 'soulweave' })

  const cfg = { memoryBackend: 'builtin', memoryDbPath: dbPath, legacyMemoryDbPath: legacyPath }
  const backend = createMemoryBackend(cfg)
  assert.equal(backend.id, 'builtin', '新池只该识别为 builtin')
  const status = backend.legacyStatus()
  assert.equal(status.ok, true, '旧库应能被只读挂载')
  assert.equal(status.counts.lesson.active, 1, '旧库 lesson 应有一条 active')
  const legacyHit = backend.legacySearch('代理', 5)
  assert.ok(legacyHit.entries.some((entry) => String(entry.snippet ?? '').includes('旧库教训')), '旧库检索应命中')

  const sources = createRecallSources(cfg)
  const memorySource = sources.find((source) => source.id === 'memory')
  assert.ok(memorySource, '应有 memory 检索源')
  const merged = await memorySource.search(['代理'], 5)
  assert.ok(merged.entries.some((entry) => String(entry.loc).startsWith('旧库/')), '双读应带出旧库条目并标注来源')
  assert.ok(merged.entries.some((entry) => !String(entry.loc).startsWith('旧库/')), '新池仍应优先在场')
  assert.equal(merged.entries[0].loc.startsWith('旧库/'), false, '新池条目应排在第一')

  // 预算回退口：七层表缺失时读 memories / todos
  assert.ok(loadLessonHead(dbPath).includes('先开代理'), 'loadLessonHead 应回退读 memories')
  assert.ok(loadMemoryHeads(dbPath, 3).length >= 1, 'loadMemoryHeads 应回退读 memories')
  assert.equal(countResidentEntries(dbPath), builtinMemory.countResident(dbPath), '常驻条数应与 builtin 口径一致')
  assert.ok(loadPendingItems(dbPath, 3).some((item) => String(item).includes('R19 待办')), 'loadPendingItems 应回退读 todos')

  // 旧库只读：比对前后文件字节数不变
  const before = readFileSync(legacyPath).length
  backend.legacySearch('代理', 5)
  assert.equal(readFileSync(legacyPath).length, before, '旧库不该被写')
})

await test('R20', '魂织第四刀：单写入口支持 id 更新/状态归档，soul_project 读全景，反思轮纯函数', async () => {
  const dir = join(root, 'r20')
  mkdirSync(dir, { recursive: true })
  const dbPath = join(dir, 'soul.db')
  const cfg = { memoryDbPath: dbPath, memoryBackend: 'builtin' }

  const first = remember(cfg, { content: 'R20 旧内容：待更新', kind: 'fact', project: 'soulweave' })
  assert.ok(first.ok, '首次写入应成功')
  const updated = remember(cfg, { id: first.id, content: 'R20 新内容：更新后' })
  assert.ok(updated.ok, '按 id 更新应成功')
  assert.equal(updated.version, 2, '正文变化应升版本')
  const row = builtinMemory.getMemory(dbPath, first.id)
  assert.equal(row.content, 'R20 新内容：更新后', '正文应更新')
  assert.equal(row.project, 'soulweave', '更新时没给的 project 应沿用旧值')

  const stale = remember(cfg, { id: first.id, status: 'stale' })
  assert.ok(stale.ok, '只改状态应成功')
  assert.equal(builtinMemory.getMemory(dbPath, first.id).status, 'stale', '状态应改为 stale')

  remember(cfg, { content: 'R20 项目待办：接第四刀', kind: 'todo', project: 'soulweave' })
  const tools = createTools(normalizeConfig({ ...config, memoryDbPath: dbPath, memoryBackend: 'builtin' }))
  const projectTool = tools.find((tool) => tool.name === 'soul_project')
  assert.ok(projectTool, '应注册 soul_project')
  const panorama = await projectTool.execute({ project: 'soulweave' })
  assert.ok(panorama.text.includes('R20 项目待办'), '项目全景应带出未结 todo')

  assert.equal(shouldInjectReflect({ events: [], everyTurns: 0, step: 1 }), false, 'reflectEvery=0 应永不触发')
  const calls = [
    { type: 'assistant/message', data: { message: { content: [{ type: 'tool-call', name: 'x' }, { type: 'tool-call', name: 'y' }] } } },
  ]
  assert.equal(shouldInjectReflect({ events: calls, everyTurns: 2, step: 2 }), false, '非首步不插')
  assert.equal(shouldInjectReflect({ events: calls, everyTurns: 2, step: 1 }), true, '够次数应插')
  const prompt = buildReflectPrompt({ projectList: 'soulweave', everyTurns: 2 })
  assert.ok(prompt.includes(REFLECT_MARK) && prompt.includes('soul_remember'), '反思提示应含标记与写入口')
  const withMark = [...calls, { type: 'user/message', data: { content: [{ type: 'text', text: prompt }] } }]
  assert.equal(shouldInjectReflect({ events: withMark, everyTurns: 1, step: 1 }), false, '有反思标记后应重置计数')
})

await test('R21', '魂织第六刀：soul_todo 列未结、标完成、恢复', async () => {
  const dbPath = join(root, 'soul-r21.db')
  const cfg = normalizeConfig({ ...config, memoryDbPath: dbPath, memoryBackend: 'builtin' })
  const written = remember(cfg, { content: 'R21 待办：把 todo 标完成', kind: 'todo', project: 'soulweave' })
  assert.ok(written.todo?.id, 'remember 应写出 todo id')
  const todoId = written.todo.id
  const tools = createTools(cfg)
  const todoTool = tools.find((tool) => tool.name === 'soul_todo')
  assert.ok(todoTool, '应注册 soul_todo')
  const listed = await todoTool.execute({ action: 'list', project: 'soulweave' })
  assert.ok(listed.text.includes(todoId) && listed.text.includes('R21 待办'), '列表应带未结 todo')
  const done = await todoTool.execute({ action: 'done', id: todoId })
  assert.ok(done.ok && done.text.includes('done'), '标完成应成功')
  assert.equal(builtinMemory.listTodos(dbPath, { project: 'soulweave' }).length, 0, '完成后未结应为空')
  const reopened = await todoTool.execute({ action: 'reopen', id: todoId })
  assert.ok(reopened.ok, '恢复应成功')
  assert.equal(builtinMemory.listTodos(dbPath, { project: 'soulweave' }).length, 1, '恢复后应回到未结')
  const missing = await todoTool.execute({ action: 'done', id: 'no-such-todo' })
  assert.equal(missing.ok, false, '不存在的 id 应报错')
  const noId = await todoTool.execute({ action: 'done' })
  assert.equal(noId.ok, false, 'done 缺 id 应报错')
})

await test('R22', '魂织第七刀：curator 并入（体检/候选/归档保护/备份）', async () => {
  const dbPath = join(root, 'soul-r22.db')
  const cfg = normalizeConfig({ ...config, memoryDbPath: dbPath, memoryBackend: 'builtin', notesDir: join(root, 'notes-r22'), archiveProtectedProjects: ['demo'] })
  const a = remember(cfg, { content: 'R22 普通事实：可归档', kind: 'fact', importance: 1 })
  const b = remember(cfg, { content: 'R22 人格条目：受保护', kind: 'soul', importance: 2 })
  remember(cfg, { content: 'R22 demo 项目：受保护', kind: 'project', project: 'demo', importance: 1 })
  const tools = createTools(cfg)
  const audit = tools.find((tool) => tool.name === 'soul_audit')
  const archive = tools.find((tool) => tool.name === 'soul_archive')
  assert.ok(audit && archive, '应注册 soul_audit / soul_archive')
  const auditOut = await audit.execute({ writeNote: false })
  assert.ok(auditOut.ok && auditOut.text.includes('总计 3'), auditOut.text)
  const dry = await archive.execute({ ids: [a.id] })
  assert.ok(dry.ok && dry.text.includes('可归档'), dry.text)
  const drySoul = await archive.execute({ ids: [b.id] })
  assert.ok(drySoul.ok && drySoul.text.includes('受保护'), drySoul.text)
  const applied = await archive.execute({ mode: 'apply', ids: [a.id] })
  assert.ok(applied.ok && applied.text.includes('已归档 1 条'), applied.text)
  assert.equal(builtinMemory.getMemory(dbPath, a.id)?.status, 'archived', '普通条目应归档')
  assert.equal(builtinMemory.getMemory(dbPath, b.id)?.status, 'active', '受保护条目不能被动')
  const rejected = await archive.execute({ mode: 'apply', ids: [b.id] })
  assert.equal(rejected.ok, false, '保护条目 apply 必须拒绝')
  const unknown = await archive.execute({ mode: 'apply', ids: ['no-such-id'] })
  assert.equal(unknown.ok, false, '未知 id 整单拒绝')
  const backupDir = join(dirname(dbPath), 'backup')
  assert.ok(readdirSync(backupDir).some((f) => f.endsWith('.db')), 'apply 应生成备份')
})

await test('R23', '魂织第九刀：core/memory/storage 宿主隔离（io 单入口，机器守卫）', async () => {
  // 2026-11-26：原来只扫 core/ 顶层，漏掉 memory/ 与子目录——0.12.0 的
  // memory/graph.mjs 直接 import node:fs 就是这样溜过去、到 CI 才红的。
  const projDir = dirname(fileURLToPath(import.meta.url))
  const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) return walk(full)
    return entry.isFile() && /\.(mjs|js)$/.test(entry.name) ? [full] : []
  })
  const relOf = (file) => relative(projDir, file).replace(/\\/g, '/')
  const violations = []
  for (const layer of ['core', 'memory', 'storage']) {
    for (const file of walk(join(projDir, layer))) {
      const name = relOf(file)
      const text = readFileSync(file, 'utf8')
      for (const match of text.matchAll(/from\s+['"]([^'"]+)['"]/g)) {
        const spec = match[1]
        if (!spec.startsWith('node:')) continue
        if (spec === 'node:sqlite' && name === 'storage/driver.mjs') continue
        violations.push(`${name}: ${spec}`)
      }
      for (const line of text.split(/\r?\n/)) {
        const t = line.trim()
        if (t.startsWith('*') || t.startsWith('//') || t.startsWith('/*')) continue
        if (/\bprocess\.(env|cwd)\b/.test(line)) violations.push(`${name}:process`)
      }
    }
  }
  assert.deepEqual(violations, [], '违规：' + violations.join(', '))
  assert.ok(existsSync(join(projDir, 'io.mjs')), 'io.mjs 必须存在')
})

await test('R24', '魂织第九刀：库打不开时读/写都优雅降级，不抛给宿主', async () => {
  // 1) 目录只读（mkdir 失败）：写路径返回 ok:false，不抛
  configureIo({ mkdirSync: () => { throw new Error('EACCES: read-only file system') } })
  try {
    assert.ok(ioStatus().injected, '应处于注入态')
    const put = builtinMemory.putMemory(join(root, 'r24-missing', 'x.db'), { content: 'x' })
    assert.equal(put.ok, false, '建库失败应返回 ok:false')
    assert.ok(String(put.error || '').length > 0, '应带错误说明')
  } finally {
    resetIo()
  }
  assert.ok(ioStatus().injected, 'resetIo 后必须恢复宿主基线（不是空实现）')
  mkdirSync(join(root, 'r24-probe'), { recursive: true })
  assert.ok(existsSync(join(root, 'r24-probe')), 'resetIo 后 mkdirSync 必须真的能建目录')
  // 2) 库路径是目录：DatabaseSync 构造必抛，ensureDb 应兜住返回 null
  const dirAsDb = join(root, 'r24-not-a-db')
  mkdirSync(dirAsDb, { recursive: true })
  assert.equal(builtinMemory.getMemory(dirAsDb, 'x'), null, '损坏库读应返回 null')
  const miss = builtinMemory.search(dirAsDb, ['x'], 3)
  assert.ok(miss && Array.isArray(miss.entries) && miss.entries.length === 0, '损坏库召回应返回空集')
  const badPut = builtinMemory.putMemory(dirAsDb, { content: 'x' })
  assert.equal(badPut.ok, false, '损坏库写应返回 ok:false')
})

await test('R25', '魂织第九刀：工具执行边界兜底（非对象入参 / execute 抛错）', async () => {
  const guard = guardTool('soul_probe', async (args) => {
    if (args.boom) throw new Error('SQLITE_BUSY: database is locked')
    return { ok: true, text: 'args=' + JSON.stringify(args) }
  })
  // 兜底会往 stderr 打一行「已兜住」。这里接管 console.error：
  // ① 别让预期日志混进 check 输出、被误读成真故障；② 顺手断言它确实打了。
  const logs = []
  const origError = console.error
  console.error = (...parts) => logs.push(parts.join(' '))
  try {
    const fromNull = await guard(null)
    assert.ok(fromNull.ok, 'null 入参应被归一为空对象')
    const fromStr = await guard('not-an-object')
    assert.equal(fromStr.ok, true, '字符串入参不应崩')
    assert.ok(fromStr.text.includes('{}'), '字符串应被当成空对象')
    const crashed = await guard({ boom: true })
    assert.equal(crashed.ok, false, 'execute 抛错应转成 ok:false')
    assert.ok(crashed.text.includes('SQLITE_BUSY'), '错误原文要带出来')
    assert.equal(logs.length, 1, '抛错一次只记一条日志')
    assert.ok(logs[0].includes('soul_probe') && logs[0].includes('已兜住'), `兜底日志要带工具名与「已兜住」：${logs[0]}`)
  } finally {
    console.error = origError
  }
})

await test('R26', '魂织第九刀：原文库失败熔断（坏一次后不再每次白等 15 秒）', async () => {
  resetIndexCircuit()
  const idxDir = join(root, 'r26-soul-index')
  mkdirSync(idxDir, { recursive: true })
  writeFileSync(join(idxDir, 'query.py'), '# fake query.py for fault injection\n')
  let spawns = 0
  configureIo({
    spawnProcess: () => {
      spawns += 1
      throw new Error('spawn python ENOENT')
    },
  })
  try {
    const first = await searchIndexSource({ soulIndexDir: idxDir, soulIndexPython: 'python' }, ['x'], 3)
    assert.ok(first.note.includes('原文库启动失败'), first.note)
    const second = await searchIndexSource({ soulIndexDir: idxDir, soulIndexPython: 'python' }, ['x'], 3)
    assert.ok(second.note.includes('熔断'), '第二次应命中熔断：' + second.note)
    assert.equal(spawns, 1, '熔断期内不许再 spawn')
    assert.ok(indexCircuitState().open, '熔断器应为打开态')
    assert.equal(indexCircuitState().fails, 1, '只记一次失败')
  } finally {
    resetIo()
    resetIndexCircuit()
  }
  assert.equal(indexCircuitState().open, false, '复位后熔断器应关闭')
})

await test('R27', '记忆库健康检查：能区分「没命中」与「库坏了」', async () => {
  // ① 正常库：可用、能读出诊断信息
  const okDb = join(root, 'r27-ok.db')
  builtinMemory.ensureDb(okDb)?.close() // ensureDb 返回的活连接必须显式关，否则 Windows 上删不掉文件
  putMemory(okDb, { content: '健康检查靶子', level: 'fact' })
  const h1 = health(okDb)
  assert.equal(h1.ok, true, '正常库应可用：' + JSON.stringify(h1))
  assert.equal(h1.stage, 'done', '阶段应为 done')
  assert.ok(h1.records >= 1, '记录数应 >= 1，实际 ' + h1.records)
  assert.ok(typeof h1.journalMode === 'string' && h1.journalMode.length > 0, '应读出 journal_mode')
  assert.ok(typeof h1.busyTimeout === 'number', '应读出 busy_timeout')
  assert.ok(renderHealth(h1).includes('可用'), '摘要应写明可用')

  // ② 正常「没命中」不算坏库 —— 这正是今天踩过的坑
  const miss = builtinMemory.search(okDb, ['绝不存在的词'], 1)
  assert.equal(miss.degraded, false, '没命中时 degraded 应为 false')
  assert.equal(isBrokenSearchResult(miss), false, '没命中不等于坏库')
  // ②b 有命中时也要明确 degraded=false（结构化信号，不靠 note 文本）
  const hitOne = builtinMemory.search(okDb, ['健康检查'], 1)
  assert.equal(hitOne.degraded, false, '有命中时 degraded 应为 false')
  assert.ok(hitOne.entries.length >= 1, '应命中那条靶子')

  // ③ 真坏库要能被识别。注意别用「不存在的路径」测：search→withDbCreating→ensureDb 会把它建出来，
  //    建出来的空库是「能开、没命中」，不是坏库。要用非 SQLite 文件。
  const junk = join(root, 'r27-junk.db')
  writeFileSync(junk, 'not a database at all, just text')
  const broken = builtinMemory.search(junk, ['a'], 1)
  assert.equal(broken.degraded, true, '库打不开时 degraded 应为 true')
  assert.equal(broken.reason, 'db-unavailable', '应带结构化原因')
  assert.equal(isBrokenSearchResult(broken), true, '非 SQLite 文件应判为坏库')

  // ④ 不存在的路径 → stage=exists（health 不建库，所以这里能测出来）
  const h2 = health(join(root, 'r27-missing', 'x.db'))
  assert.equal(h2.ok, false, '不存在的库不该判可用')
  assert.equal(h2.stage, 'exists', '失败阶段应为 exists')

  // ⑤ 路径是目录 → 明确说不是 SQLite 文件
  const dirPath = join(root, 'r27-dir')
  mkdirSync(dirPath, { recursive: true })
  const h3 = health(dirPath)
  assert.equal(h3.ok, false, '目录不该判可用')
  assert.ok(h3.reason.includes('目录'), '原因要点明是目录：' + h3.reason)
  assert.equal(isBrokenSearchResult(builtinMemory.search(dirPath, ['a'], 1)), true, '目录应判为坏库')

  // ⑥ 非 SQLite 文件 → 不许误判成可用
  const h4 = health(junk)
  assert.equal(h4.ok, false, '杂物文件不该判可用：' + JSON.stringify(h4))

  // ⑦ 空路径 → stage=path
  assert.equal(health('').stage, 'path', '空路径失败阶段应为 path')
})

await test('R28', '待办短锚点：模型照着抄就能精确结账', async () => {
  // ① 从真实 id 格式取名
  assert.equal(anchorOf('t-mno8x-k3f9'), 'k3f9', '应取最后一段')
  assert.equal(anchorOf('t-abc-xy12'), 'xy12')
  assert.equal(anchorOf('T-MNO8X-K3F9'), 'k3f9', '大小写不敏感')

  // ② 拿不到就返回空串，不许给一个错的
  assert.equal(anchorOf(''), '', '空 id 返回空锚点')
  assert.equal(anchorOf('t-mno8x'), 'mno8x', '两段时取第二段（也是合法锚点）')
  assert.equal(anchorOf('交材料'), '', '中文不是锚点')
  assert.equal(anchorOf('t-mno8x-'), '', '尾段为空返回空')

  // ③ 识别：3–6 位、必须含字母
  assert.equal(looksLikeAnchor('k3f9'), true)
  assert.equal(looksLikeAnchor('abc'), true, '3 位合法')
  assert.equal(looksLikeAnchor('a1b2c3'), true, '6 位合法')
  assert.equal(looksLikeAnchor('ab'), false, '2 位太短')
  assert.equal(looksLikeAnchor('a1b2c3d4'), false, '8 位太长')
  assert.equal(looksLikeAnchor('1125'), false, '纯数字不认（会和日期混）')
  assert.equal(looksLikeAnchor('交材料'), false)
  assert.equal(looksLikeAnchor(''), false)

  // ④ 解析 ※结 正文：带括号也能认
  assert.deepEqual(parseSettle('k3f9'), { kind: 'anchor', value: 'k3f9' })
  assert.deepEqual(parseSettle('[k3f9]'), { kind: 'anchor', value: 'k3f9' })
  assert.deepEqual(parseSettle('#k3f9'), { kind: 'anchor', value: 'k3f9' })
  assert.deepEqual(parseSettle('（k3f9）'), { kind: 'anchor', value: 'k3f9' })
  assert.deepEqual(parseSettle('  K3F9  '), { kind: 'anchor', value: 'k3f9' })

  // ⑤ 不像锚点就退回文本，交给文本匹配兜底
  assert.deepEqual(parseSettle('交材料给王工'), { kind: 'text', value: '交材料给王工' })
  assert.deepEqual(parseSettle(''), { kind: 'empty', value: '' })

  // ⑥ 渲染：有锚点带出来，没有就只给内容
  assert.equal(renderAnchored('交材料', 't-mno8x-k3f9'), '交材料 [k3f9]')
  assert.equal(renderAnchored('交材料', '坏id'), '交材料')
  assert.equal(renderAnchored('  交材料  ', ''), '交材料', '内容要 trim')
})

await test('R29', '到期行：空输入零输出，窗口/过期/锚点正确', async () => {
  const now = new Date(2026, 10, 25, 10, 0).getTime() // 2026-11-25 10:00 本地
  const at = (d, h, m = 0) => new Date(2026, 10, d, h, m).getTime()

  // ① 空输入一个字节都不输出
  assert.equal(renderDueLine([], { now }), '', '空数组应返回空串')
  assert.equal(renderDueLine(null, { now }), '', 'null 应返回空串')
  assert.equal(renderDueLine([{ content: '  ' }], { now }), '', '空内容要过滤')

  // ② 今天 / 明天 / 普通日期
  const line1 = renderDueLine(
    [
      { content: '交材料', at: at(25, 15), state: 'upcoming', anchor: 'k3f9' },
      { content: '复盘', at: at(26, 9), state: 'upcoming', anchor: 'b7c1' },
      { content: '周会', at: at(28, 14), state: 'upcoming' },
    ],
    { now },
  )
  assert.ok(line1.startsWith('⏰ '), line1)
  assert.ok(line1.includes('今天 15:00 交材料 [k3f9]'), line1)
  assert.ok(line1.includes('明天 09:00 复盘 [b7c1]'), line1)
  assert.ok(line1.includes('11-28 14:00 周会'), line1)

  // ③ 过期单独成组，且排后面
  const line2 = renderDueLine(
    [
      { content: '对账', at: at(24, 9), state: 'overdue', anchor: 'x1y2' },
      { content: '交材料', at: at(26, 9), state: 'upcoming' },
    ],
    { now },
  )
  assert.ok(line2.includes('已过期 1 条：对账 [x1y2]'), line2)
  assert.ok(line2.indexOf('交材料') < line2.indexOf('已过期'), '未到期的排前面')

  // ④ 超出 maxItems 标 +N
  const many = Array.from({ length: 5 }, (_, i) => ({
    content: `第${i + 1}件事`,
    at: at(26, 9 + i),
    state: 'upcoming',
  }))
  const line3 = renderDueLine(many, { now, maxItems: 2 })
  assert.ok(line3.includes('+3'), '超出要标 +N：' + line3)

  // ⑤ listDueItems 的窗口：太远不提、太久沉底、非法日期计入 invalid
  const dbPath = join(root, 'r29.db')
  builtinMemory.putTodo(dbPath, { content: '太远的事', due: new Date(now + 5 * 86400_000).toISOString() })
  builtinMemory.putTodo(dbPath, { content: '临近的事', due: new Date(now + 3600_000).toISOString() })
  builtinMemory.putTodo(dbPath, { content: '已过期的事', due: new Date(now - 86400_000).toISOString() })
  builtinMemory.putTodo(dbPath, { content: '太久以前', due: new Date(now - 10 * 86400_000).toISOString() })
  builtinMemory.putTodo(dbPath, { content: '日期写坏', due: '明天九点' })
  builtinMemory.putTodo(dbPath, { content: '无日期', due: '' })
  const { items, invalid } = builtinMemory.listDueItems(dbPath, { now })
  const names = items.map((x) => x.content)
  assert.equal(names.includes('太远的事'), false, '超 leadMs 不该提')
  assert.equal(names.includes('太久以前'), false, '超 grace 不该提')
  assert.equal(names.includes('临近的事'), true, '一小时内该提')
  assert.equal(names.includes('已过期的事'), true, '一天前该提')
  assert.equal(names.includes('无日期'), false, '没 due 不提到期行')
  assert.equal(invalid, 1, '「明天九点」解析不出，应计入 invalid，实际 ' + invalid)
  assert.equal(items.find((x) => x.content === '已过期的事').state, 'overdue')
  assert.ok(items.every((x) => x.anchor.length > 0), '每条都要带锚点')

  // ⑥ 空库：零候选、零渲染
  const none = builtinMemory.listDueItems(join(root, 'r29-empty.db'), { now })
  assert.equal(none.items.length, 0, '空库应无候选')
  assert.equal(renderDueLine(none.items, { now }), '', '空候选渲染空串')

  // ⑦ 推断时刻要透到底：落库标记 → listDueItems 读回 → 现状段显示「约」
  const assumedDb = join(root, 'r29-assumed.db')
  builtinMemory.putTodo(assumedDb, {
    content: '只给了日期',
    due: new Date(now + 5 * 3600_000).toISOString(),
    dueAssumed: 1,
  })
  builtinMemory.putTodo(assumedDb, {
    content: '钉死的时刻',
    due: new Date(now + 6 * 3600_000).toISOString(),
  })
  const { items: mixed } = builtinMemory.listDueItems(assumedDb, { now })
  assert.equal(mixed.length, 2, '两条都该在窗口里')
  assert.equal(mixed.find((x) => x.content === '只给了日期').assumed, true, 'due_assumed 要能读回来')
  assert.equal(mixed.find((x) => x.content === '钉死的时刻').assumed, false, '没标记的应是精确')
  const mixedLine = renderDueLine(mixed, { now })
  assert.ok(mixedLine.includes('约 '), '推断时刻要显示「约」：' + mixedLine)
  assert.equal((mixedLine.match(/约 /g) ?? []).length, 1, '只有推断那条带「约」：' + mixedLine)
})

await test('R32', '待办 id 随机段必须含字母——否则锚点为空、※结 结不了账', async () => {
  // 起因：id 曾用 `Math.random().toString(36).slice(2,6)`，约 0.6% 概率产出纯数字，
  // 而 anchorOf 要求至少一个字母 → 那条待办没有锚点，现状段带不出来，永远结不掉。
  // 这不是测试不稳，是被测代码有概率性缺陷（check 偶发红过一次）。

  // ① 生成器本身：2000 次里不许有一次没字母
  let noLetter = 0
  for (let i = 0; i < 2000; i += 1) {
    if (!/[a-z]/.test(builtinMemory.randomAnchor())) noLetter += 1
  }
  assert.equal(noLetter, 0, `2000 次生成里有 ${noLetter} 次没有字母`)

  // ② 端到端：连造 50 条待办，每条都必须拿得到锚点
  //    （概率验证在 ①，这里只验链路通——50 次跑 0.6% 的缺陷没有统计意义，别拿它当把关）
  const dbPath = join(root, 'r32.db')
  const empty = []
  for (let i = 0; i < 50; i += 1) {
    const saved = builtinMemory.putTodo(dbPath, { content: `第 ${i} 条` })
    if (anchorOf(saved?.id) === '') empty.push(saved?.id)
  }
  assert.equal(empty.length, 0, `有 ${empty.length} 条待办拿不到锚点：${empty.slice(0, 3).join('、')}`)

  // ③ 拿到的锚点要能被 ※结 认回来
  const first = builtinMemory.listTodos(dbPath, { status: 'pending', limit: 1 })[0]
  assert.equal(anchorOf(first.id), anchorOf(first.id).toLowerCase(), '锚点应为小写')
  assert.equal(looksLikeAnchor(anchorOf(first.id)), true, `锚点格式不合规：${first.id}`)
})

await test('R30', '中文时间解析：认得出就精确，认不出就 null（绝不兜底）', async () => {
  const base = new Date(2026, 10, 25, 9, 0) // 2026-11-25 周三 09:00
  const at = (text) => {
    const r = parseDue(text, base)
    return r === null ? null : `${r.iso.slice(0, 10)} ${r.iso.slice(11, 16)}`
  }

  // ① 相对天 + 中文时刻
  assert.equal(at('明天九点交作业'), '2026-11-26 09:00')
  assert.equal(at('后天下午三点开会'), '2026-11-27 15:00')

  // ② 绝对月日 + 时段
  assert.equal(at('11月30日下午3点前提交'), '2026-11-30 15:00')
  assert.equal(at('2026-12-01 10:00 上线'), '2026-12-01 10:00')

  // ③ 只有日期 → 默认 09:00，并标 assumedTime
  const d3 = parseDue('三天后复盘', base)
  assert.equal(`${d3.iso.slice(0, 10)} ${d3.iso.slice(11, 16)}`, '2026-11-28 09:00')
  assert.equal(d3.assumedTime, true, '只有日期时要标默认时刻')

  // ④ 周
  assert.equal(at('下周三给回复'), '2026-12-02 09:00')
  assert.equal(at('周五对一下'), '2026-11-27 09:00')

  // ⑤ 只有时刻：今天已过则明天
  assert.equal(at('8:30 开会'), '2026-11-26 08:30')
  assert.equal(at('上午10点半提醒我'), '2026-11-25 10:30')
  assert.equal(at('晚上十点收工'), '2026-11-25 22:00')

  // ⑥ 相对小时 / 分钟
  assert.equal(at('两个小时以后看结果'), '2026-11-25 11:00')
  assert.equal(at('半小时后叫我'), '2026-11-25 09:30')

  // ⑦ 跨年：已过去的月日算明年
  assert.equal(at('1月5日交表'), '2027-01-05 09:00')

  // ⑦b 常见缩写：明早 / 明晚 / 今晚 / 下个月 X 号
  assert.equal(at('明早把报告发出去'), '2026-11-26 08:00')
  assert.equal(at('今晚复盘一下'), '2026-11-25 20:00')
  assert.equal(at('明晚八点视频会'), '2026-11-26 20:00', '写了具体时刻就用那个')
  assert.equal(at('下个月5号上线'), '2026-12-05 09:00')
  assert.equal(at('下月15号交表'), '2026-12-15 09:00')

  // ⑦c 裸时刻：「八点」按当前时段推最近的未来 —— 晚上说八点就是今晚
  const atWith = (hourOfDay, text) => {
    const r = parseDue(text, new Date(2026, 10, 25, hourOfDay, 0))
    return r === null ? null : `${r.iso.slice(0, 10)} ${r.iso.slice(11, 16)}`
  }
  assert.equal(atWith(9, '八点'), '2026-11-25 20:00', '上午 9 点说「八点」→ 今晚 20:00（比明早更近）')
  assert.equal(atWith(19, '八点'), '2026-11-25 20:00', '晚上 7 点说「八点」→ 今晚 20:00')
  assert.equal(atWith(21, '八点'), '2026-11-26 08:00', '晚上 9 点说「八点」→ 今晚已过，明早 08:00')
  assert.equal(atWith(1, '八点'), '2026-11-25 08:00', '凌晨 1 点说「八点」→ 今天 08:00')
  // 带冒号的精确写法不做时段推断，默认上午
  assert.equal(atWith(19, '9:30 开会'), '2026-11-26 09:30', '19 点说 9:30 → 明天上午')
  // 歧义标记只打在裸时刻上
  assert.equal(parseDue('八点', new Date(2026, 10, 25, 19, 0)).ambiguous, true)
  assert.equal(parseDue('晚上八点', new Date(2026, 10, 25, 19, 0)).ambiguous, false, '说了晚上就不算歧义')

  // ⑦d 截止式表述：这些词本身就是时刻，按 09:00 处理就是写错时间
  const at12 = (t) => {
    const r = parseDue(t, new Date(2026, 10, 25, 12, 0))
    return r === null ? null : `${r.iso.slice(0, 10)} ${r.iso.slice(11, 16)}`
  }
  assert.equal(at12('下周五下班前交材料'), '2026-12-04 18:00', '下班前 = 18:00')
  assert.equal(at12('下班后再说'), '2026-11-25 19:00')
  assert.equal(at12('午休前回个电话'), '2026-11-26 12:00')
  assert.equal(at12('睡前写日报'), '2026-11-25 22:00')
  assert.equal(at12('明天上班前过一遍'), '2026-11-26 09:00')
  assert.equal(at12('下周五 18:30 交'), '2026-12-04 18:30', 'HH:mm 比截止词更精确')
  assert.equal(parseDue('月底前整理抽屉', new Date(2026, 10, 25, 12, 0)), null, '「月底前」仍然不猜')
  // matched 必须是原文片段，否则 route 摘不掉
  assert.equal(parseDue('午休前回个电话', new Date(2026, 10, 25, 12, 0)).matched.includes('午休前'), true)
  assert.equal(parseDue('下班前交', new Date(2026, 10, 25, 12, 0)).matched.includes('下班前'), true)

  // ⑦e 「收工前」同义于「下班前」（真机踩过：「今天收工前」曾落成今天 09:00 已过期）
  assert.equal(at12('今天收工前把材料提交'), '2026-11-25 18:00', '收工前 = 18:00')
  assert.equal(at12('收工后再说'), '2026-11-25 19:00')

  // ⑦f 说了哪天但没说几点、默认 09:00 已过 → 必须降级，不许写过去的时间
  assert.equal(parseDue('今天交材料', new Date(2026, 10, 25, 12, 0)), null, '「今天」+默认时刻已过 → 降级')
  assert.equal(at12('明天交材料'), '2026-11-26 09:00', '「明天」+默认时刻未到 → 仍可用')
  // 裸时刻不受这条影响：nearestFuture 已保证未来
  assert.equal(at12('八点开会') !== null, true, '裸时刻仍应解析')

  // ⑧ 认不出就是 null —— 这条最重要
  assert.equal(parseDue('月底结账', base), null, '「月底」不许猜')
  assert.equal(parseDue('以后再处理', base), null)
  assert.equal(parseDue('trace.db 按天分表', base), null)
  assert.equal(parseDue('', base), null)
  assert.equal(parseDue(undefined, base), null)
})

await test('R31', '记录路由：记/办/结 各走各的，认不出就降级', async () => {
  const dbPath = join(root, 'r31.db')
  const base = new Date(2026, 11, 1, 9, 0) // 2026-12-01 09:00

  // ① 记 → memories
  const r1 = routeRecords([{ kind: 'recall', text: 'WAL 对写写没有帮助' }], { dbPath, now: base })
  assert.equal(r1.ok, true)
  assert.equal(r1.written.memories.length, 1)

  // ② 办 带日期 → todos + 锚点
  const r2 = routeRecords([{ kind: 'todo', text: '明天九点交材料' }], { dbPath, now: base })
  assert.equal(r2.written.todos.length, 1, '应进 todos')
  const t = r2.written.todos[0]
  assert.ok(t.anchor.length > 0, '要带锚点')
  assert.ok(t.due.startsWith('2026-12-02T09:00'), '到期应为明天九点，实际 ' + t.due)
  assert.equal(t.text, '交材料', '正文里的时间要摘掉，否则渲染成「明天 09:00 明天九点交材料」')
  assert.equal(t.original, '明天九点交材料', '原文要留档')

  // ③ 办 认不出日期 → 降级成记忆 + 警告
  const r3 = routeRecords([{ kind: 'todo', text: '月底把账结了' }], { dbPath, now: base })
  assert.equal(r3.written.todos.length, 0, '认不出日期不许进 todos')
  assert.equal(r3.written.memories.length, 1, '应降级为记忆')
  assert.equal(r3.warnings[0].kind, 'todo-no-due', '要留警告')
  assert.equal(r3.written.memories[0].degraded, true)

  // ④ 结 按锚点 → done
  const r4 = routeRecords([{ kind: 'settle', text: t.anchor }], { dbPath, now: base })
  assert.equal(r4.written.settled.length, 1, '应结掉一条')
  assert.equal(r4.written.settled[0].by, 'anchor')
  assert.equal(builtinMemory.listTodos(dbPath, { status: 'pending' }).length, 0, '结完不该还有未结')

  // ⑤ 结 找不到 → 只警告，不动数据
  const r5 = routeRecords([{ kind: 'settle', text: 'zzzz' }], { dbPath, now: base })
  assert.equal(r5.written.settled.length, 0)
  assert.equal(r5.warnings[0].kind, 'settle-not-found')
  assert.equal(r5.failed.length, 0, '找不到不算失败')

  // ⑥ 结 文本兜底：新建一条再按内容结
  const r6 = routeRecords([{ kind: 'todo', text: '明天九点对账' }], { dbPath, now: base })
  const r7 = routeRecords([{ kind: 'settle', text: '对账' }], { dbPath, now: base })
  assert.equal(r7.written.settled.length, 1, '文本兜底应能结掉')
  assert.equal(r7.written.settled[0].by, 'text')
  assert.ok(r6.written.todos[0].anchor.length > 0)

  // ⑦ 缺 dbPath → 失败但不抛
  const r8 = routeRecords([{ kind: 'recall', text: 'x' }], { dbPath: '' })
  assert.equal(r8.ok, false)
  assert.equal(r8.failed.length, 1)

  // ⑧ 摘要文案
  assert.ok(renderRouteResult(r2).includes('待办 1'), renderRouteResult(r2))
})

await test('R33', 'SDK 承诺面：不碰宿主、核心导出必须在、且不许无限膨胀', async () => {
  // ① 静态：从 sdk.mjs 出发递归解析相对 import，不许出现 adapters/ 或裸包名
  const { execFileSync } = await import('node:child_process')
  const { pathToFileURL } = await import('node:url')
  const HERE = dirname(fileURLToPath(import.meta.url))

  const seen = new Set()
  const bad = []
  const walk = (file) => {
    if (seen.has(file)) return
    seen.add(file)
    const src = readFileSync(file, 'utf8')
    const specs = [
      ...src.matchAll(/^\s*(?:import|export)\b[^\n]*?\bfrom\s+['"]([^'"$]+)['"]/gm),
      ...src.matchAll(/^\s*import\s+['"]([^'"$]+)['"]/gm),
    ].map((x) => x[1])
    for (const spec of specs) {
      if (spec.startsWith('node:')) { bad.push(`${basename(file)} -> ${spec}（SDK 面不许碰 node:）`); continue }
      if (!spec.startsWith('.')) { bad.push(`${basename(file)} -> ${spec}`); continue }
      const next = join(dirname(file), spec)
      if (next.includes('adapters')) { bad.push(`${basename(file)} -> ${spec}`); continue }
      if (existsSync(next)) walk(next)
    }
  }
  walk(join(HERE, 'sdk.mjs'))
  assert.deepEqual(bad, [], 'SDK 依赖图越界：' + bad.join('、'))

  // ② 运行时：独立进程加载。adapters/dsh 依赖 ctx，真引了必然崩——
  //    能单独 import 成功，比任何静态分析都硬。
  const expr = `import(${JSON.stringify(pathToFileURL(join(HERE, 'sdk.mjs')).href)}).then(m => console.log(JSON.stringify(Object.fromEntries(Object.entries(m).map(([k, v]) => [k, typeof v])))))`
  const mod = JSON.parse(execFileSync(process.execPath, ['-e', expr], { encoding: 'utf8' }).trim())

  // ③ 必须有：缺一个就是搬漏了
  const MUST = ['composeSoulState', 'renderDueLine', 'routeRecords', 'renderRouteResult', 'parseDue',
    'anchorOf', 'looksLikeAnchor', 'parseSettle', 'renderAnchored',
    'putMemory', 'search', 'putTodo', 'listTodos', 'listDueItems', 'setTodoStatus',
    'health', 'renderHealth', 'isBrokenSearchResult', 'initMemoryDb']
  for (const name of MUST) assert.equal(mod[name], 'function', `SDK 核心导出缺失：${name}`)

  // ④ 不许太多：多一个就多一份语义化版本承诺。上限这条比下限有用——
  //    旧版断言 `> 100` 恰恰会把「没做筛选」判成通过。
  const n = Object.keys(mod).length
  assert.ok(n <= 40, `sdk 导出了 ${n} 个（上限 40），没做稳定性筛选`)

  // ⑤ 向后兼容：index.js 仍把不承诺面带出来，旧消费者零改动
  assert.equal(typeof normalizeConfig, 'function')
  assert.equal(typeof estimateTokens, 'function')

  // ⑥ 1.0 硬验收：用一个拒绝一切 node:* 解析的 loader 再 import 一次 sdk.mjs。
  //    静态扫描会漏掉动态 import 与间接链；这条是运行时真拒绝。
  const probe = execFileSync(
    process.execPath,
    [
      '--experimental-loader',
      pathToFileURL(join(HERE, 'tools', 'no-node-loader.mjs')).href,
      join(HERE, 'tools', 'probe-no-node.mjs'),
    ],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  )
  assert.match(probe, /sdk 导出数: 20/, 'loader 探针应报 20 个导出')
})

await test('R34', '记录捕获：一行多触发词按位置拆段（※办 与 ※记 不再互相吞）', () => {
  const text = [
    '普通讨论 ※记 这里不算，因为不在行首',
    '※办：明天十点交材料 ※记：别用裸文件名写文件',
    '※记：单独一条',
    '※办「明天九点交材料」',
    '- ※结：交材料',
  ].join('\n')
  const got = extractRecords(text).records.map((r) => `${r.kind}:${r.text}`)
  assert.deepEqual(got, [
    'todo:明天十点交材料',
    'recall:别用裸文件名写文件',
    'recall:单独一条',
    'settle:交材料',
  ], JSON.stringify(got))

  const three = splitTriggers('※办：A ※记：B ※结：C')
  assert.deepEqual(three.entries.map((e) => e.kind), ['todo', 'recall', 'settle'], '三词一行')
  assert.deepEqual(three.entries.map((e) => e.text), ['A', 'B', 'C'], '三段正文')
  assert.deepEqual(splitTriggers('※记： ※办：B').empty, ['recall'], '空段要单独报')
  assert.deepEqual(splitTriggers('讨论 ※记：x').entries, [], '行首不是触发词就不抓')
  assert.deepEqual(splitTriggers('> ※记：x').entries, [], '引用块不抓')
})

await test('R35', '首装兜底：最小人格骨架可解析，autoInitSoul 默认开且可关', () => {
  const parsed = parseSoul(MINIMAL_SOUL)
  assert.ok(parsed.sections['身份'].length >= 3, '身份至少 3 条')
  assert.ok(parsed.sections['认知'].length >= 2, '认知至少 2 条')
  assert.ok(parsed.sections['禁令'].length >= 2, '禁令至少 2 条')
  assert.equal(normalizeConfig({}).autoInitSoul, true, '默认开')
  assert.equal(normalizeConfig({ autoInitSoul: false }).autoInitSoul, false, '可关')
})

await test('R36', '首装兜底真的落盘：没有 soul.md 时 prestep 写最小骨架并注入本轮', async () => {
  const p = join(root, 'auto-init-soul.md')
  if (existsSync(p)) rmSync(p)
  const handler = createPreStepHandler({
    config: { ...config, soulPath: p, autoInitSoul: true },
    now: () => new Date('2026-11-26T22:00:00+08:00'),
    pendingLoader: () => [],
  })
  const decision = await runHandler(handler, 1)
  assert.ok(existsSync(p), 'soul.md 没被创建')
  const text = readFileSync(p, 'utf8')
  assert.ok(text.includes('## 身份') && text.includes('## 禁令'), '骨架缺小节')
  const injected = decision.messages
    .filter((m) => m?.source?.kind === 'soul')
    .map((m) => m.content.map((part) => part.text).join(''))
    .join('\n')
  assert.ok(injected.includes('还没起'), '骨架没有被注入本轮')
})

await test('R37', '关键词写入：归一化/标准词复用/todos 带词/动词表可扩展', () => {
  // 1. 触发词正文与关键词分离
  const one = extractRecords('※记：重启问题修好了 ｜ 关键词：重啟、DeepSeek')
  assert.equal(one.records[0].text, '重启问题修好了')
  assert.deepEqual(one.records[0].keywords, ['重启', 'deepseek'])

  // 2. 括号式同样认
  const two = extractRecords('※办：明天交材料（关键词：材料, 待办）')
  assert.equal(two.records[0].text, '明天交材料')
  assert.deepEqual(two.records[0].keywords, ['材料', '待办'])

  // 3. 动词表可扩展：额外 kind 不改解析层
  const custom = extractRecords('※查：旧事', {
    triggers: { recall: '', todo: '', settle: '', lookup: '※查' },
  })
  assert.equal(custom.records[0].kind, 'lookup')
  assert.deepEqual(custom.byKind.lookup.map((x) => x.text), ['旧事'])
  assert.deepEqual(custom.byKind.recall, [])

  // 4. 落库：同词不同写法复用第一次的标准写法
  const db = join(root, 'keywords.db')
  routeRecords([{ kind: 'recall', text: '关键词第一条', keywords: ['重啟', '記憶庫'] }], { dbPath: db })
  routeRecords([{ kind: 'recall', text: '关键词第二条', keywords: ['重启', '记忆库'] }], { dbPath: db })
  const handle = builtinMemory.openDb(db)
  const rows = handle.prepare('select content, keywords from memories order by created_at').all()
  handle.close()
  const byText = new Map(rows.map((row) => [row.content, row.keywords]))
  assert.equal(byText.get('关键词第一条'), '重启 记忆库')
  assert.equal(byText.get('关键词第二条'), '重启 记忆库')

  // 5. 待办也带关键词
  routeRecords([{ kind: 'todo', text: '明天交材料', keywords: ['材料'] }], { dbPath: db })
  const todos = builtinMemory.listTodos(db, { limit: 5 })
  assert.equal(todos.length, 1)
  assert.equal(todos[0].keywords, '材料')
})

await test('R38', '触发词条目进词网：关键词成 kw 节点、重复消费幂等', () => {
  const db = join(root, 'net-bridge.db')
  const res = routeRecords(
    [
      { kind: 'recall', text: '桥接链路已接通', keywords: ['词网', '魂织'] },
      { kind: 'todo', text: '明天九点补桥接测试', keywords: ['测试'] },
    ],
    { dbPath: db },
  )
  assert.equal(res.written.memories.length, 1)
  assert.equal(res.written.todos.length, 1)

  const entries = [
    ...res.written.memories.map((m) => ({ id: m.id, text: m.text, keywords: m.keywords })),
    ...res.written.todos.map((x) => ({ id: x.id, text: x.text, keywords: x.keywords })),
  ]
  const first = bridgeEntries(db, entries)
  assert.equal(first.written, 2)

  // builtinMemory.openDb 是只读的（给检索用）；词网要读写，直接开一个
  const handle = new DatabaseSync(db)
  ensureTreeSchema(handle)
  const summaries = handle.prepare("select id, text from summary where sid='memprobe'").all()
  assert.equal(summaries.length, 2)
  const terms = handle.prepare("select term from kw where term in ('词网','魂织','测试')").all().map((x) => x.term)
  assert.deepEqual(terms.sort(), ['测试', '词网', '魂织'].sort())
  const links = handle.prepare(
    "select count(*) as n from kw_link l join kw k on k.id=l.kw_id where k.term in ('词网','魂织','测试')",
  ).get()
  assert.equal(Number(links.n), 3)

  // 同一批再桥一次：不涨行数
  bridgeEntries(db, entries)
  const again = handle.prepare("select count(*) as n from summary where sid='memprobe'").get()
  assert.equal(Number(again.n), 2)
  handle.close()
})

await test('R39', '冷启动回填：源库切 turn/frag、写前备份、重跑不产生孤儿', () => {
  const src = join(root, 'coldstart-src.db')
  const mem = join(root, 'coldstart-mem.db')
  const s = new DatabaseSync(src)
  s.exec(`CREATE TABLE messages(
    id INTEGER PRIMARY KEY, sid TEXT, seq INT, time INT, role TEXT, text TEXT, origin TEXT DEFAULT 'raw')`)
  const ins = s.prepare('INSERT INTO messages(sid,seq,time,role,text) VALUES (?,?,?,?,?)')
  const sid = 'session-test'
  ins.run(sid, 1, 1000, 'user', '第一轮：聊聊词网冷启动')
  ins.run(sid, 2, 1001, 'assistant', '好，第一次回复')
  ins.run(sid, 3, 1002, 'tool', '这是工具噪音，不应进 frag')
  ins.run(sid, 4, 1003, 'user', '第二轮：再补一句')
  ins.run(sid, 5, 1004, 'assistant', '第二次回复')
  s.close()

  const run = () => execFileSync(process.execPath, [
    'tools/build-tree.mjs',
    '--db', src,
    '--mem-db', mem,
    '--apply',
    '--json', join(root, 'coldstart-report.json'),
  ], { cwd: process.cwd(), encoding: 'utf8' })

  run()
  const db = new DatabaseSync(mem)
  const summaries = db.prepare('SELECT COUNT(*) AS n FROM summary').get().n
  const frags = db.prepare('SELECT COUNT(*) AS n FROM frag').get().n
  const links = db.prepare('SELECT COUNT(*) AS n FROM frag_summary').get().n
  assert.equal(Number(summaries), 2)
  assert.ok(Number(frags) > 0)
  assert.equal(Number(links), Number(frags))
  const toolFrag = db.prepare("SELECT COUNT(*) AS n FROM frag WHERE text LIKE '%工具噪音%'").get().n
  assert.equal(Number(toolFrag), 0)

  run()
  const frags2 = db.prepare('SELECT COUNT(*) AS n FROM frag').get().n
  assert.equal(Number(frags2), Number(frags))
  db.close()

  const backups = readdirSync(root).filter((f) => f.startsWith('coldstart-mem.db.bak-'))
  assert.ok(backups.length >= 2, `expected >=2 backups, got ${backups.length}`)
})

await test('R18', 'kw_link 权重按当前 N/df 重算，旧刻度清零', async () => {
  const { kwWeight, recalibrateKwWeights, kwWeightStats } = await import('./core/tree/weights.mjs')
  const db = new DatabaseSync(':memory:')
  db.exec(`
    CREATE TABLE summary (id TEXT PRIMARY KEY);
    CREATE TABLE kw (id INTEGER PRIMARY KEY, term TEXT, df INTEGER);
    CREATE TABLE kw_link (summary_id TEXT, kw_id INTEGER, tf INTEGER, weight REAL);
  `)
  for (let i = 0; i < 10; i++) db.prepare('INSERT INTO summary(id) VALUES (?)').run(`s${i}`)
  db.prepare('INSERT INTO kw(id,term,df) VALUES (1,?,1)').run('稀有词')
  db.prepare('INSERT INTO kw(id,term,df) VALUES (2,?,10)').run('常见词')
  // 模拟旧实现：写入时按当时的 N/df 算，之后语料长大不再更新
  db.prepare('INSERT INTO kw_link VALUES (?,?,?,?)').run('s0', 1, 1, 0.8602)
  db.prepare('INSERT INTO kw_link VALUES (?,?,?,?)').run('s0', 2, 2, 0.8602)
  assert.equal(kwWeight(1, 1, 10), Number(Math.log(11).toFixed(4)))
  const before = kwWeightStats(db)
  assert.equal(before.stale, 2, '两条旧边都应判为过期')
  const out = recalibrateKwWeights(db)
  assert.equal(out.changed, 2)
  assert.equal(out.applied, true)
  assert.equal(kwWeightStats(db).stale, 0, '重算后不应再有误差')
  const row = db.prepare('SELECT weight FROM kw_link WHERE kw_id=1').get()
  assert.equal(Number(row.weight), kwWeight(1, 1, 10))
  db.close()
})

await test('R40', '召回记账 + 一轮备选：注入标记/单槽/清空', async () => {
  const path = join(root, 'recall-feedback.db')
  const rec = recordRecallEvents(path, {
    session: 's1',
    turn: 1,
    querySha: 'abcd1234',
    queryTerms: '记忆 召回',
    events: [
      { summary_id: 'a:t1', rank: 1, score: 0.9, channel: 'recall', injected: true },
      { summary_id: 'a:t2', rank: 2, score: 0.4, channel: 'recall' },
    ],
  })
  assert.equal(rec.ok, true, rec.error || '记账失败')
  assert.equal(rec.count, 2)
  const db = new DatabaseSync(path)
  const rows = db.prepare('SELECT summary_id, rank, injected FROM recall_event ORDER BY rank').all()
  db.close()
  assert.equal(rows.length, 2, '应写 2 行 recall_event')
  assert.equal(Number(rows[0].injected), 1, 'top1 应标 injected=1')
  assert.equal(Number(rows[1].injected), 0, '备选应标 injected=0')

  putRecallCandidates({
    session: 's1',
    turn: 1,
    entries: [
      { id: 'a:t1', text: 'top', score: 0.9, injected: true },
      { id: 'a:t2', text: '备选', score: 0.4 },
    ],
  })
  const slot = getRecallCandidates()
  assert.equal(slot.items.length, 2, '备选单槽应有 2 条')
  assert.equal(slot.items[1].id, 'a:t2')
  assert.equal(slot.items[1].injected, false)
  clearRecallCandidates()
  assert.equal(getRecallCandidates(), null, '清空后应返回 null')
  return '记账 2 行 / injected 标记 / 备选单槽 / 清空 4 项'
})

await test('V1', '时效 / 取代链：过期与未来条不召回，supersede 后只剩新条', async () => {
  const script = join(dirname(fileURLToPath(import.meta.url)), 'scripts', 'test-validity.mjs')
  const out = execFileSync(process.execPath, [script], { encoding: 'utf8' })
  assert.match(out, /PASS 20\/20/)
  return '独立脚本 20 项全过'
})

await test('V2', 'MCP 宿主全链路：驱动注册、时效过滤、supersede 与边落库', async () => {
  const script = join(dirname(fileURLToPath(import.meta.url)), 'scripts', 'test-mcp.mjs')
  const out = execFileSync(process.execPath, [script], { encoding: 'utf8' })
  assert.match(out, /PASS 17\/17/)
  return '真实 stdio JSON-RPC 17 项全过'
})

await test('S1', '工具 schema 只用单类型：dsh-tools 不接受 type 数组', async () => {
  const tools = createTools(config)
  const bad = []
  const walk = (node, path, toolName) => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node.type)) bad.push(`${toolName}.${path}.type=${JSON.stringify(node.type)}`)
    for (const [key, value] of Object.entries(node)) walk(value, path ? `${path}.${key}` : key, toolName)
  }
  for (const tool of tools) {
    walk(tool.parameters, '', tool.name)
    walk(tool.result, '', tool.name)
  }
  assert.deepEqual(bad, [], `存在 type 数组：${bad.join('; ')}`)
  return `${tools.length} 个工具全部单类型`
})

for (const r of results) {
  const mark = r.ok ? 'PASS' : 'FAIL'
  console.log(`${mark} ${r.id.padEnd(6)} ${r.title.padEnd(width)}  ${r.detail}`)
}
console.log(`\n${results.length - failed}/${results.length} 通过；靶子目录 ${root}`)
const observedResults = results.filter((r) => r.id.startsWith('O'))
if (observedResults.length > 0) {
  const okCount = observedResults.filter((r) => r.ok).length
  console.log(`新增观测断言（O*）：${okCount}/${observedResults.length} 通过`)
}
rmSync(root, { recursive: true, force: true })

if (failed > 0) {
  console.error(`失败 ${failed} 条`)
  process.exit(1)
}







