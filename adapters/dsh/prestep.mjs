// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * dsh 宿主：pre-step 注入处理器（允许 ctx，业务全在 core）。
 */
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { basename, dirname, join, resolve } from 'node:path'
import { appendLog, asText, clip, estimateTokens, logLine, sha256, PLUGIN_DIR } from '../../core/text.mjs'
import { MESSAGE_KIND, MEMORY_HEAD_LIMIT } from '../../core/constants.mjs'
import { buildReflectPrompt, shouldInjectReflect } from '../../core/reflect.mjs'
import { normalizeConfig, readRouterLines } from '../../core/config.mjs'
import { EMPTY_SOUL, MINIMAL_SOUL, composeSoul, composeSoulStable, composeSoulState, decideReload, planSoulSplit, readSoulSources } from '../../core/soul.mjs'
import { readSnapshot as readPersonaSnapshot } from '../../core/persona.mjs'
import { RECALL_TEXT_MAX_CHARS, SOUL_ASSOC_KIND, SOUL_RECALL_KIND, SOUL_STATE_KIND, SOUL_TRIGGER_KIND, pickRecallEntry, planStateEmit, renderRecall, resetRecallCooldownOnReload } from '../../core/recall-state.mjs'
import { applyBudgetPlan, countPinnedEntries, countResidentEntries, countSnapshotEntries, countSnapshots, countSoulNodes, detectPinnedAnomalies, detectSnapshotDrift, eventsOfSession, isSnapshotMessage, lastUserTexts, loadLessonHead, loadMemoryHeads, loadPendingItems, maybeLogTier, measureInjections, measureRequestBudget, planBudget, planSnapshotPrune, rememberUserTexts, snapshotMetaOf, soulTargetIndex, textOfMessage } from '../../core/budget.mjs'
import { isDreamTurn, maybeRunProbe } from '../../core/probe.mjs'
import { createSoulMessage, resolveWorkspace, zoneRowsOf } from '../../core/prompt.mjs'
import { loadTriggers, pickTriggerText, pickUserTexts, resetTriggerCooldownOnReload, selectTriggers } from '../../core/triggers.mjs'
import { createMemoryBackend, searchMemoryByContext, wordsOf } from '../../core/search.mjs'
import { pickLastToolCall } from '../../core/toolcall.mjs'
import { bumpWhenHit, timeWindowOf } from '../../memory/when.mjs'
import { createRecallSources, pickSceneEntry, readRulesIndex, searchSceneCards } from '../../core/recall.mjs'
import { describeWindow } from '../../core/time-window.mjs'
import { recordRecallMiss } from '../../core/recall-miss.mjs'
import { associateByPPR } from '../../memory/assoc.mjs'
import { isRememberQuery, pickRememberWords, searchRememberSources } from '../../core/remember-fallback.mjs'

import { createMomentumStore, MOMENTUM_RESET } from '../../memory/momentum.mjs'
import { momentumSignalsOf } from '../../memory/scene.mjs'
import { searchMatrixRecall } from '../../core/tree/recall-bridge.mjs'
import { putRecallCandidates } from '../../core/tree/recall-candidates.mjs'
import { recordRecallEvents } from '../../core/tree/feedback.mjs'

/** 查询词表：只用于召回记账，不参与检索。中文取 bigram，英文/数字取整词。 */
function queryTermsOf(text) {
  const lower = String(text ?? '').toLowerCase()
  const out = []
  for (const match of lower.matchAll(/[a-z0-9_]{2,}/g)) out.push(match[0])
  const cjk = lower.replace(/[^\u4e00-\u9fff]+/g, ' ')
  for (const run of cjk.split(/\s+/)) {
    for (let i = 0; i + 1 < run.length; i += 1) out.push(run.slice(i, i + 2))
  }
  return [...new Set(out)].slice(0, 40).join(' ')
}

export function createPreStepHandler(options = {}) {
  const config = options.config ?? normalizeConfig(options)
  const now = typeof options.now === 'function' ? options.now : () => new Date()
  const timeZone = asText(options.timeZone) || 'Asia/Shanghai'
  const logger = options.logger ?? null
  const backend = createMemoryBackend(config)
  const pendingLoader = typeof options.pendingLoader === 'function'
    ? options.pendingLoader
    : () => backend.listPending(config.pendingLimit)
  let pendingCache = { at: 0, items: [] }
  // 记忆联动（2026-10-31）：rules + lesson 里 importance>=3 的最近几条，压成「我记得」一行。
  const memoryLoader = typeof options.memoryLoader === 'function'
    ? options.memoryLoader
    : () => backend.listHeads(MEMORY_HEAD_LIMIT)
  let memoryCache = { at: 0, items: [] }
  // 第二刀：在场档（当前项目 + 未结 todo）。项目名取 workspace 末段，和记忆里的 project 字段对齐。
  const presentLoader = typeof options.presentLoader === 'function'
    ? options.presentLoader
    : (project) => backend.listPresent(project, MEMORY_HEAD_LIMIT)
  let presentCache = { at: 0, project: '', value: { project: '', pending: [], memories: [], searchable: 0 } }
  // 2026-11-04 第二阶段：state 只放 lesson 头 1 条，跟其余 loader 一样 60s 一取。
  let lessonCache = { at: 0, text: '' }
  /** 规则索引缓存（2026-11-12）：60s 内复用，避免每一步都扫目录。 */
  let rulesCache = { at: 0, lines: [], entries: [], count: 0, shown: 0, tokens: 0 }
  // 2026-11-04：本进程内哪些会话已经发过稳定段。不能用历史事件数判——
  // 老会话历史里有 200+ 条魂引，但早被挤出模型上下文。
  const stableSent = new Set()
  /** 压缩/重载后强制补发一次状态段（2026-12-15）。 */
  const stateReload = new Map()
  /**
   * 2026-11-10 触发器冷却：`Map<sessionKey, Map<triggerId, ts>>`，只在进程内，不落盘。
   * 重启后从不冷却开始——宁可多发一条，也不要因为冷启动丢掉该提醒的那一轮。
   */
  const triggerCooled = new Map()
  /** 2026-11-10：「读不到触发器文件」只告警一次（同一路径同一原因），否则每 turn 刷一行。 */
  const triggerWarned = new Set()
  /** 2026-11-11 v2：召回冷却与告警节流，形状与 trigger 一致（session → id → ts）。 */
  const recallCooled = new Map()
  /** 2026-12-01：场景卡命中的概念词冷却（session → 词 → ts），避免同一个词反复拖同一张卡。 */
  const sceneTermCooled = new Map()
  const recallWarned = new Set()
  /** 2026-11-21 v0.4.2 条件触发（when_ctx）冷却，形状同 recall（session → id → ts）。 */
  const whenCooled = new Map()
  /** 2026-11-21 第 3 条：未命中的 when-scan 每 10 步只留一行（soul.log 已 10 MB）；计数器给命中率留分母。 */
  let whenScanSteps = 0
  let whenScanMisses = 0
  /** 每轮最多 1 条 when 注入：记最后一次真发的 turn。 */
  let whenLastTurn = null
  /** when 注入失败的告警节流（session + 原因）。 */
  const whenWarned = new Set()
  /**
   * 召回检索入口：先走摘要矩阵（词图 + 覆盖，无命题门），空命中再回退旧记忆后端。
   * check.mjs 仍可用 options.recallSearcher 注入假后端，覆盖整条链。
   */
  /** 当前 workspace 末段（dsh- 前缀已去掉），供召回层做在场项目加权。 */
  let currentProject = ''
  const matrixSearcher = typeof options.matrixSearcher === 'function'
    ? options.matrixSearcher
    : (query, limit) => searchMatrixRecall(config.memoryDbPath, query, limit, { project: currentProject })
  /**
   * 2026-12-03：「记得」兜底要查的四个旧档源——原文句 / 原文库 / 封存段 / 笔记。
   * 直接复用 soul_recall 的源定义，不另写一套检索。
   */
  const rememberSources = Array.isArray(options.rememberSources)
    ? options.rememberSources
    : createRecallSources(config)
        .filter((s) => s.enabled !== false && ['sent', 'index', 'archive', 'notes'].includes(s.id))
        .map((s) => ({ label: String(s.label).replace(/^[\u2460-\u2468]\s*/, ''), search: s.search }))
  const recallChain = typeof options.recallSearcher === 'function'
    ? options.recallSearcher
    : async (query, limit, ctx = {}) => {
        /* 2026-12-01：sessionKey 是「每次调用」的，闭包里拿不到——只能由调用方传进来。 */
        const sceneSessionKey = ctx.sessionKey ?? 'unknown'
        /* 2026-12-07：场景卡不再独占——命中后继续跑矩阵，最后合并（纳：「多一条而已」）。 */
        let sceneHit = null
        /* 2026-12-01：落空要能复盘——场景卡几张、时间窗是什么、矩阵几条，都得在 miss 那一行里。 */
        let sceneHitN = 0
        let sceneWinDesc = ''
        let sceneNoteText = ''
        /**
         * 场景卡优先（2026-11-29）：概念词（如「拳交」）在原文里不出现，
         * 词网/命题矩阵都捞不到；卡上已经挂好概念，命中 3 个以上 bigram 才认。
         */
        try {
          const scene = searchSceneCards(config, wordsOf(query), limit, query)
          sceneHitN = (scene?.entries ?? []).length
          sceneWinDesc = scene?.window ? describeWindow(scene.window) : ''
          sceneNoteText = scene?.note || ''
          /* 2026-12-01：卡目录在、但一张都没对上——这是「场景卡哑火」，跟「目录没配」要分开。 */
          if (!sceneHitN && !sceneNoteText) {
            appendLog(config.logPath, logLine(Date.now(), 'scene-miss', `q=${clip(query, 40)} words=${wordsOf(query).length} win=${sceneWinDesc || '-'}`))
          }
              /* 2026-12-01：卡目录没配好时 searchSceneCards 只回 note 不抛错，这里必须留痕。 */
          if (!(scene?.entries ?? []).length && scene?.note) {
            appendLog(config.logPath, logLine(Date.now(), 'scene-note', `dir=${config.sceneCardsDir || '-'} note=${scene.note}`))
          }
          /* 2026-12-01：时间窗命中情况进日志——「为什么浮出来的是这张」要能复盘。 */
          if (scene?.window) {
            appendLog(config.logPath, logLine(Date.now(), 'scene-window', `win=${describeWindow(scene.window)} inwin=${(scene.entries ?? []).filter((e) => e.inWindow).length}/${(scene.entries ?? []).length} q=${clip(query, 40)}`))
          }
          const now = Date.now()
          const termCooled = sceneTermCooled.get(sceneSessionKey) ?? new Map()
          const hit = pickSceneEntry(scene?.entries ?? [], {
            now,
            cooldownMs: (config.recallCooldownMinutes ?? 60) * 60_000,
            cardCooled: recallCooled.get(sceneSessionKey) ?? new Map(),
            termCooled,
          })
          if (hit) {
            /* 2026-12-01：锚点有没有带出来、注入文本多长，看日志就够，不用猜。 */
            appendLog(config.logPath, logLine(now, 'scene-hit', `card=${hit.id} anchor=${hit.anchor ? 'yes' : 'no'} words=${(hit.matchedWords ?? []).join(',')} len=${(hit.snippet ?? '').length}`))
            for (const w of hit.matchedWords ?? []) termCooled.set(w, now)
            sceneTermCooled.set(sceneSessionKey, termCooled)
            sceneHit = hit
          }
          /**
           * 2026-12-01：话题锚在、只是卡在冷却里 → 这轮什么都不注入。
           * 以前会继续回退到命题矩阵，拿「卡片」「小汐」这种泛词捞一条毫不相干的记忆来凑。
           */
          /* 2026-12-07：冷却中也不独占，继续让矩阵跑。 */
        } catch (error) {
          /* 场景卡读不了不影响下面两条路——但必须留痕，否则「没命中」和「抛错」分不开。 */
          appendLog(config.logPath, logLine(Date.now(), 'scene-warn', `场景卡读取失败：${error?.message ?? error}`))
        }
        const matrix = await Promise.resolve(matrixSearcher(query, limit))
        // 召回日志：分开记「实体命中」和「矩阵命中」，免得下次只能猜是没执行还是没匹配。
        if (matrix && Array.isArray(matrix.entries) && matrix.entries.length) {
          const first = matrix.entries[0]
          appendLog(
            config.logPath,
            logLine(Date.now(), 'matrix-hit', `n=${matrix.entries.length} entity=${first.entity ? 'yes' : 'no'} origin=${first.origin ? `yes(${String(first.origin).length}字)` : 'no'} related=${matrix.entries.reduce((n, e) => n + (e.related?.length || 0), 0)} note=${clip(matrix.note || '-', 80)} id=${clip(String(first.id), 40)}`)
          )
        }
        /* 2026-12-07：场景卡与矩阵/后端合并，场景卡排最前（同一天的现场优先）。 */
        const withScene = (result) => {
          if (!sceneHit) return result
          const base = Array.isArray(result?.entries) ? result.entries : []
          const keyOf = (e) => String(e?.id ?? e?.loc ?? '')
          if (base.some((e) => keyOf(e) === keyOf(sceneHit))) {
            return { ...(result ?? {}), entries: base, note: `${result?.note ?? ''}·场景卡同条` }
          }
          return {
            ...(result ?? {}),
            entries: [sceneHit, ...base],
            note: `${result?.note ?? ''}·场景卡`,
          }
        }
        if (matrix && matrix.suppressFallback === true) return withScene(matrix)
        if (matrix && Array.isArray(matrix.entries) && matrix.entries.length) return withScene(matrix)
        const legacy = await Promise.resolve(backend.search(query, limit))
        return withScene(legacy)
      }

  /**
   * 2026-12-03 v2（伊纳指出的）：主链命中 ≠ 答得上「你还记得…」。
   * 矩阵命中的常是另一条泛记忆，而封存段/笔记根本不在主链上。
   * 所以「记得」问句一律补查旧档；命中就放最前——注入只挑第一条。
   */
  const recallSearcher = async (query, limit, ctx = {}) => {
    const primary = await recallChain(query, limit, ctx)
    if (!isRememberQuery(query)) return primary
    const t0 = Date.now()
    const words = pickRememberWords(query)
    const remembered = await searchRememberSources({ query, words, sources: rememberSources, limit })
    const primaryEntries = Array.isArray(primary?.entries) ? primary.entries : []
    appendLog(
      config.logPath,
      logLine(
        Date.now(),
        'remember-fallback',
        `q=${clip(query, 40)} words=${words.join('|') || '-'} pre=${primaryEntries.length} src=${Object.entries(remembered.stats.bySource).map(([k, v]) => `${k}:${v}`).join(',')} take=${remembered.stats.take} ms=${Date.now() - t0} note=${clip(remembered.note, 60)}`
      )
    )
    if (!remembered.entries.length) return primary
    const key = (e) => String(e?.loc ?? e?.id ?? '')
    const seen = new Set(primaryEntries.map(key))
    /* 2026-12-07：兜底不再无条件排最前。t7324 实测：矩阵抓到 5 条触手旧事，
       兜底却把刚说的「纳才没那么有记性，不过现在可以问问」排第一，注入只挑第一条 → 全被挤掉。
       只有主链为空、或兜底那条正文确实同时含查询的最长两个内容词时，才让它排最前。 */
    const queryWords = pickRememberWords(query)
    const answersQuery = (entry) => {
      if (queryWords.length === 0) return false
      const text = String(entry?.content ?? entry?.snippet ?? entry?.text ?? '')
      return queryWords.every((w) => text.includes(w))
    }
    const rememberedFirst = primaryEntries.length === 0 || answersQuery(remembered.entries[0])
    const merged = rememberedFirst
      ? [...remembered.entries, ...primaryEntries.filter((e) => !seen.has(key(e)))]
      : [...primaryEntries, ...remembered.entries.filter((e) => !seen.has(key(e)))]
    return { entries: merged.slice(0, Math.max(2, Number(limit) || 2)), note: `${remembered.note}${primary?.note ? `+${primary.note}` : ''}` }
  }
  /** 2026-11-21 v0.4.2：when 匹配入口；默认走 searchMemoryByContext，check.mjs 用 options.whenSearcher 注入假后端。 */
  const whenSearcher = typeof options.whenSearcher === 'function'
    ? options.whenSearcher
    : (cfg, ctx, limit) => searchMemoryByContext(cfg, ctx, limit)
  /** 2026-11-21 第 3 条：命中计数入口；默认写 when_index，check.mjs 用 options.whenBump 注入假实现。 */
  const whenBump = typeof options.whenBump === 'function'
    ? options.whenBump
    : (entry) => bumpWhenHit(config.memoryDbPath, entry.level, entry.id)
  /** 2026-11-26 v0.12.2 第六路：PPR 联想入口；默认 associateByPPR，check.mjs 用 options.assocSearcher 注入假实现。 */
  const assocSearcher = typeof options.assocSearcher === 'function'
    ? options.assocSearcher
    : ({ seeds, limit, alpha }) => associateByPPR(config.memoryDbPath, { seeds, limit, alpha })
  /** 2026-12-02 势能接线：scene 估算的 toolMsWindow/toolCount + 亲密强度 → 每会话 momentum。 */
  const momentumStore = typeof options.momentumStore === 'object' && options.momentumStore
    ? options.momentumStore
    : createMomentumStore({ file: join(config.stateDir, 'momentum.json') })
  /** 2026-11-26 v0.12.2 第六路：同 session 同 id 冷却 / 告警节流 / 每轮最多一次 / 扫描分母。 */
  const assocCooled = new Map()
  const assocWarned = new Set()
  let assocLastTurn = null
  let assocScanSteps = 0
  let assocScanMisses = 0
  // 待办 A：分区行（计数现扫，索引只定顺序），也是 60s 内复用。
  const zoneLoader = typeof options.zoneLoader === 'function' ? options.zoneLoader : () => zoneRowsOf(config)
  let zoneCache = { at: 0, rows: [] }

  const handler = async (payload, next) => {
    const decision = await next()
    if (!decision || decision.kind === 'reject') return decision
    if (payload?.signal?.aborted === true) return decision

    const at = now()
    let soulSources = readSoulSources([config.soulPath, ...config.extraSoulPaths])
    // 首装兜底：一个 soul.md 都没有时落一份最小骨架，只写一次、绝不覆盖。
    // 不这么做的话，新装用户第一眼看到的是空人格。
    if (!soulSources.soul && config.autoInitSoul) {
      try {
        if (!existsSync(config.soulPath)) {
          mkdirSync(dirname(config.soulPath), { recursive: true })
          writeFileSync(config.soulPath, MINIMAL_SOUL, 'utf8')
          logger?.info?.(`dsh-soul: 没找到 ${config.soulPath}，已写入最小人格骨架，可直接编辑`)
          soulSources = readSoulSources([config.soulPath, ...config.extraSoulPaths])
        }
      } catch (err) {
        logger?.warn?.(`dsh-soul: 最小人格骨架写入失败：${err?.message ?? err}`)
      }
    }
    const soul = soulSources.soul
    if (!soul && logger?.warn) logger.warn(`dsh-soul: 读不到 ${config.soulPath}，本轮只注入「现在在哪 / 怎么查」`)
    // v0.1.2 P1 R4：extraSoulPaths 里某个文件缺失时不报错，写一条 soul-warn 后继续用剩下的。
    // 主文件缺失已有上面那条更长的提示，这里不重复记第二遍。
    for (const missingPath of soulSources.missing) {
      if (missingPath === config.soulPath) continue
      const warning = `dsh-soul: 魂引文件缺失，已跳过：${missingPath}`
      appendLog(config.logPath, logLine(at, 'soul-warn', warning))
      logger?.warn?.(warning)
    }

    if (at.getTime() - pendingCache.at > 60_000) {
      pendingCache = { at: at.getTime(), items: pendingLoader() }
    }
    if (at.getTime() - memoryCache.at > 60_000) {
      memoryCache = { at: at.getTime(), items: memoryLoader() }
    }
    if (at.getTime() - zoneCache.at > 60_000) {
      zoneCache = { at: at.getTime(), rows: zoneLoader() }
    }

    const session = payload?.agent?.session
    const workspace = resolveWorkspace(payload, options)
    const rawProject = basename(workspace).toLowerCase()
    const projectName = rawProject.startsWith('dsh-') ? rawProject.slice(4) : rawProject
    currentProject = projectName
    if (at.getTime() - presentCache.at > 60_000 || presentCache.project !== projectName) {
      presentCache = { at: at.getTime(), project: projectName, value: presentLoader(projectName) }
    }

    // §5 的顺序：先让别人让步，再拿剩下多少给魂引 —— 绝不先把自己砍到 40 再回头
    // 发现封存目录整块（400tok）还占着位置。这里用「魂引最小 40tok」预估一次，
    // 得到该砍谁；砍完再按真实剩余预算渲染魂引。
    const others = (decision.messages ?? []).filter((message) => message?.source?.kind !== MESSAGE_KIND)
    const othersMeasured = measureInjections(others)
    const minSoul = Math.min(config.soulMaxTokens, 40)
    const reserve = planBudget(
      { perClass: othersMeasured.perClass, total: othersMeasured.total + minSoul },
      config.totalMaxTokens,
    )
    const kept = config.enforceBudget && reserve.cut.length > 0 ? applyBudgetPlan(others, reserve) : others
    const keptTokens = measureInjections(kept).total
    // enforceBudget=off 时不裁剪别人，所以不能拿 total 去扣——魂引按自己的上限渲染（§13.2）
    const available = config.enforceBudget
      ? Math.max(40, config.totalMaxTokens - keptTokens)
      : config.soulMaxTokens

    // 关键词路由：只有本轮最后一条 user 消息确实是群消息时，才注入「在群里」那节。
    // 判断信号来自外部（bridge 注入的 `[QQ群 xxx]` 前缀），不靠模型自知。
    const tail = (payload?.messages ?? []).slice(-2)
    const inGroup = tail.some((m) => JSON.stringify(m).includes('[QQ群'))

    // 2026-11-03：压缩后重载。压缩那一轮会把整段重述灌进 decision.messages（体量骤增），
    // 下一轮骤降。用上一轮体量对比判定「压缩后第一轮」，把三节全量渲染一次，
    // 让被 slice 截掉的条目和记忆摘要重新回到上下文里。
    // 2026-11-03 修：状态按 session 分键。原先是全局单文件，压缩代理会话会把 lastInject
    // 覆盖成自己的小值，主会话下一轮判不出「上轮很大」，reload 永远轮不到主会话。
    const reloadStateFile = join(config.stateDir, 'reload-state.json')
    let reloadState = {}
    let reloadStateCorrupt = false
    try {
      reloadState = JSON.parse(readFileSync(reloadStateFile, 'utf8'))
    } catch {
      reloadState = {}
      // 坏文件不能当空文件覆盖写：保留现场，跳过本轮回写。
      reloadStateCorrupt = existsSync(reloadStateFile)
    }
    const sessionKey = asText(session?.id) || 'unknown'
    const currentInject = measureRequestBudget(decision.messages ?? []).total
    const { reload, previousInject, sessionStates, previousState } = decideReload(
      reloadState,
      sessionKey,
      currentInject,
    )

    if (reload) appendLog(config.logPath, logLine(at, 'reload', `压缩后重载 session=${sessionKey} previous=${previousInject}tok current=${currentInject}tok`))

    // 2026-11-21 人格塑型快照：从记忆库 soul 表读「我记下的自己」，不是从 soul.md 读设定。
    const personaSnapshot = config.personaInjection
      ? readPersonaSnapshot(config.memoryDbPath, { maxItems: config.personaMaxItems, maxChars: config.personaMaxChars })
      : { text: '', items: [], builtAt: at.toISOString(), stale: false, note: 'personaInjection=false' }
    const composed = composeSoul({
      soul: soul ?? EMPTY_SOUL,
      at,
      timeZone,
      workspace,
      pending: pendingCache.items,
      pendingMode: config.pendingMode,
      router: readRouterLines(config.routerPath),
      memoryHeads: memoryCache.items,
      personaText: personaSnapshot.text,
      zones: zoneCache.rows,
      maxTokens: reload
        ? Math.max(config.soulMaxTokens, config.soulWarnTokens)
        : Math.min(config.soulMaxTokens, available),
      warnTokens: config.soulWarnTokens,
      reload,
      inGroup,
    })

    // 2026-10-28：三节超过 3 条时不再静默丢弃——一行 warn 进 soul.log（每节每轮最多一条）。
    for (const warning of composed.warnings ?? []) {
      appendLog(config.logPath, logLine(at, 'soul-warn', warning))
      logger?.warn?.(warning)
    }

    // 二期 B R2：本轮新来的长期记忆快照限流（不改历史、不改 meow-memory）。
    // 实测 `agent/pre-step` 的 decision.messages 只含本轮增量，历史快照不在里面——
    // 所以这里能做的是「让条数不再增长」，历史里已经超的只能在日志里如实报出来（见回执 H2/H3）。
    const events = eventsOfSession(session)
    // ---------------------------------------------------------------------
    // 2026-12-02 势能（SPEC-V2 §3）接线：工作态抬高 -> PPR 更保守，亲密态压低 -> 更发散。
    // 信号全部来自会话事件（估算），失败只 warn，绝不影响注入。
    // reload 即「压缩后第一轮」，用它做 MOMENTUM_RESET 的回弹点。
    // ---------------------------------------------------------------------
    let momentum = { value: MOMENTUM_RESET }
    try {
      const before = momentumStore.all().get(sessionKey)?.value ?? MOMENTUM_RESET
      const signals = momentumSignalsOf(events, {
        at: at.getTime(),
        text: lastUserTexts(events, 1)[0] ?? '',
      })
      momentum = momentumStore.observe(sessionKey, { ...signals, compacted: reload, now: at.getTime() })
      /* observe 只改内存；进程重启就丢。这里顺手落盘，小文件，失败也只是不持久化。 */
      momentumStore.save()
      appendLog(config.logPath, logLine(at, 'momentum',
        `value=${before.toFixed(2)}->${Number(momentum.value).toFixed(2)} ms=${signals.toolMsWindow} tools=${signals.toolCount} intimacy=${signals.intimacy.toFixed(2)}${reload ? ' compacted' : ''}`))
    } catch (error) {
      appendLog(config.logPath, logLine(at, 'momentum-warn', error instanceof Error ? error.message : String(error)))
    }
    // ---------------------------------------------------------------------
    // 2026-11-04 第二阶段 shadow（伊纳拍板）：只算不发。
    // 消息仍然是 legacy 整块，逐字节不变；这里只把「如果拆分会长什么样」写进日志。
    // 四个观测目标：稳定段会不会重发、压缩后会不会补、surface 节点数、pinned 有没有异常。
    // ---------------------------------------------------------------------
    if (at.getTime() - lessonCache.at > 60_000) {
      lessonCache = { at: at.getTime(), text: loadLessonHead(config.memoryDbPath) }
    }
    if (at.getTime() - rulesCache.at > 60_000) {
      rulesCache = { at: at.getTime(), ...readRulesIndex(config.rulesDir, config.rulesIndexMaxTokens) }
    }
    const shadowStable = composeSoulStable({
      soul: soul ?? EMPTY_SOUL,
      personaText: personaSnapshot.text,
      rulesIndex: rulesCache.lines,
      router: readRouterLines(config.routerPath),
      inGroup,
      maxTokens: config.soulStableMaxTokens,
    })
    const shadowState = composeSoulState({
      at,
      timeZone,
      workspace,
      pending: pendingCache.items,
      present: presentCache.value,
      searchableCount: presentCache.value.searchable ?? 0,
      zones: zoneCache.rows,
      lessonHead: lessonCache.text,
      inGroup,
      maxTokens: config.soulStateMaxTokens,
    })
    const shadowNodes = countSoulNodes(events)
    const soulHash = soul?.sha256 ?? soulSources.soul?.sha256 ?? ''
    // 历史里已有魂引节点（nodes>0）就视为「同内容已发过」；`previousState.soulHash` 的持久化
    // 留到真发阶段做（那时才有「发完写状态」的时机）。否则 `soulHash !== ''` 每轮恒真。
    const recordedHash = asText(previousState?.soulHash)
    const lastInjectedHash = recordedHash !== '' ? recordedHash : (shadowNodes > 0 ? soulHash : '')
    // 2026-11-04 修正（真发时踩到）：判「稳定段发过没有」不能用历史**事件**数——
    // 老会话历史里有 200+ 条魂引，但早被挤出模型上下文；按事件数判成「已发过」，
    // 结果真发时稳定段被跳过，这一轮的魂引只剩【现状】，人格和禁令整段消失。
    // 改用进程内记账：本进程给这个会话发过才记；重启 Set 清空 → 首次必然补发。
    const stateHash = sha256(shadowState.key ?? shadowState.text)

    const shadowPlan = planSoulSplit({
      surfaceHasStable: stableSent.has(sessionKey),
      reload,
      soulHash,
      lastInjectedHash,
    })
    if (shadowPlan.injectStable) stableSent.add(sessionKey)
    const pinnedAnomalies = detectPinnedAnomalies(config.memoryDbPath)
    // 动态段按伊纳 2026-11-04 拍板：每 turn 只在第一个 step 发；压缩重载 / 哈希变化时强制补。
    // 「首轮缺段」和「从没记录过哈希」都不算补发原因——首轮本来 step=1，会自然发。
    const hashChanged = recordedHash !== '' && soulHash !== '' && soulHash !== recordedHash
    const previousStateHash = asText(previousState?.lastStateHash)
    const reloadMark = stateReload.get(sessionKey) ?? 0
    const statePlan = planStateEmit({
      turn: payload?.turn,
      step: payload?.step,
      lastStateTurn: previousState?.lastStateTurn,
      stableDue: reload === true || hashChanged || reloadMark > 0,
      stateHash,
      lastStateHash: previousStateHash,
    })
    // 0.15.7：先占一个补发代次；真正确认状态消息进了最终结果后才销账，
    // 被裁掉、legacy 没单发或中途抛错时留到下轮重试；等待期间新来的压缩不会被误清。
    let stateReloadMark = reloadMark
    if (statePlan.send) {
      stateReloadMark = reloadMark + 1
      stateReload.set(sessionKey, stateReloadMark)
    }
    const stateNodes = countSoulNodes(events, SOUL_STATE_KIND)
    // `budget=0` 是显式 kill switch（伊纳 2026-11-04 定义）：pinned 一起停是预期，不是漏装。
    const shadowLine = [
      `mode=${config.soulSplitInjection ? 'split-active' : 'split-shadow'}`,
      `stable=${shadowPlan.injectStable ? 1 : 0}`,
      `why=${shadowPlan.reason}`,
      `state=${statePlan.emit ? 1 : 0}`,
      `stateWhy=${statePlan.why}`,
      `stateSend=${statePlan.send ? 1 : 0}`,
      `stateSendWhy=${statePlan.sendWhy}`,
      `stableTok=${shadowStable.tokens}`,
      `stateTok=${shadowState.tokens}`,
      `stateChars=${shadowState.chars}`,
      `nodes=${shadowNodes}`,
      `stateNodes=${stateNodes}`,
      `pinned=${countPinnedEntries(config.memoryDbPath)}`,
      `rules=${rulesCache.shown}/${rulesCache.count}`,
      `rulesTok=${rulesCache.tokens}`,
      `budget=${config.tierBudgetChars}`,
      `anomaly=${pinnedAnomalies.length > 0 ? pinnedAnomalies.map((item) => `${item.table}:${item.count}`).join(',') : 'none'}`,
    ].join(' ')
    // 2026-11-04 真发开关：false 时逐字节走 legacy（原样一条整块）；true 时发
    // 「稳定段（缺段/重载/哈希变）+ 动态段（每 turn 首 step）」。回滚就是改回 false。
    let messages
    let stateMessage = null
    if (config.soulSplitInjection) {
      messages = [...kept]
      if (shadowPlan.injectStable) messages.push(createSoulMessage(shadowStable.text))
      if (statePlan.send) {
        stateMessage = createSoulMessage(shadowState.text, SOUL_STATE_KIND)
        messages.push(stateMessage)
      }
    } else {
      messages = [...kept, createSoulMessage(composed.text)]
    }

    /*
     * 2026-11-10 触发器注入（条件召回 v1）：只在**每 turn 第一个 step** 扫最后一条真人 user 文本，
     * 命中清单就补一条 `soul-trigger` 小消息；同一 session 同一 id 有冷却。
     * `triggerInjection=false`（默认）时整段不执行 —— legacy/split 两条路径的输出逐字节不变。
     */
    /** 2026-11-26 v0.12.2 第六路：本轮已注入的记忆 id，作为 PPR 的种子。 */
    const assocSeeds = new Set()
    let triggerUsedTokens = 0
    if (config.triggerInjection && statePlan.emit) {
      resetTriggerCooldownOnReload(triggerCooled, sessionKey, shadowPlan)
      const loaded = loadTriggers(config.triggerPath)
      if (!loaded.ok) {
        const warnKey = `${config.triggerPath}\u0000${loaded.error}`
        if (!triggerWarned.has(warnKey)) {
          triggerWarned.add(warnKey)
          const warning = `dsh-soul: 触发器文件读不了，本轮跳过：${config.triggerPath}（${loaded.error}）`
          appendLog(config.logPath, logLine(at, 'trigger-warn', warning))
          logger?.warn?.(warning)
        }
      }
      const lastText = pickTriggerText(payload?.messages, events)
      const picked = selectTriggers(lastText, loaded.triggers, {
        maxEntries: config.triggerMaxEntries,
        budgetTokens: config.triggerBudgetTokens,
      })
      const cooldownMs = config.triggerCooldownMinutes * 60_000
      const cooled = triggerCooled.get(sessionKey) ?? new Map()
      const fired = []
      for (const item of picked) {
        const last = cooled.get(item.id) ?? 0
        if (cooldownMs > 0 && at.getTime() - last < cooldownMs) continue
        messages.push(createSoulMessage(item.text, SOUL_TRIGGER_KIND))
        cooled.set(item.id, at.getTime())
        fired.push(item)
        if (item.id) assocSeeds.add(item.id)
      }
      if (fired.length > 0) {
        triggerCooled.set(sessionKey, cooled)
        triggerUsedTokens = fired.reduce((sum, item) => sum + estimateTokens(item.text), 0)
        appendLog(
          config.logPath,
          logLine(at, 'trigger', `ids=${fired.map((item) => item.id).join(',')} tokens=${triggerUsedTokens}`),
        )
      }
    }

    /*
     * 2026-11-11 v2 每轮关键记忆召回（经验层）：接在 trigger 后面，复用同一个 `statePlan.emit` 门。
     * 查询文本必须用 pickTriggerText（v1.1 那条：直接取 events 末尾会拿到压缩摘要，串味）。
     * 合并预算 conditionalBudgetTokens：先 trigger，余量给 recall；预算不够先裁 recall，不裁 state。
     * `autoRecall=false`（默认）时整段不执行 —— v1.2 的输出逐字节不变。
     */
    if (config.autoRecall && statePlan.emit) {
      resetRecallCooldownOnReload(recallCooled, sessionKey, shadowPlan)
      resetRecallCooldownOnReload(sceneTermCooled, sessionKey, shadowPlan)
      /* 2026-12-01：带上前一条用户原文，短追问（「那这条卡片出来了嘛」）才不会丢掉话题。 */
      /* 每段先各自截断：否则上一段太长会把这一句整个挤掉（2026-12-01 真事）。 */
      /* 2026-12-07：只在「这一句是短追问」时才带前一条；上一轮长句会抢走词表（t7324: words=记性|问问）。 */
      const currentText = pickUserTexts(payload?.messages, events, 1)[0] ?? ''
      const isFollowUp =
        currentText.length < 12 || /^(那|这|它|他|她|然后|所以|还有|就)/.test(currentText)
      const query = clip(
        pickUserTexts(payload?.messages, events, isFollowUp ? 2 : 1)
          .map((text) => clip(text, 60))
          .join('\n'),
        RECALL_TEXT_MAX_CHARS,
      )
      const room = config.conditionalBudgetTokens - triggerUsedTokens
      const budget = Math.min(config.recallBudgetTokens, room)
      /* 2026-12-01：门内留一行体检——「没命中」和「压根没执行」必须分得开。 */
      appendLog(
        config.logPath,
        logLine(
          at,
          'recall-gate',
          `q=${query.length} budget=${budget} msgs=${Array.isArray(payload?.messages) ? payload.messages.length : -1} events=${Array.isArray(events) ? events.length : -1} tail=${JSON.stringify(query.slice(-40))}`,
        ),
      )
      if (query && budget > 0) {
        let rows = null
        let failed = ''
        let injectedId = ''
        try {
          // 多取一些只填「备选待读」单槽；注入仍由 pickRecallEntry 从最前面挑。
          rows = await Promise.resolve(recallSearcher(query, 20, { sessionKey }))
        } catch (error) {
          failed = `search-error:${error?.message ?? error}`
        }
        const raw = Array.isArray(rows) ? rows : Array.isArray(rows?.entries) ? rows.entries : []
        /**
         * 2026-12-01：冷却中的条目不再参与挑选，让位给下一名。
         * 以前是「挑中第一名 → 发现冷却 → 静默丢弃」，整轮一条都不注入。
         */
        const cdMs = config.recallCooldownMinutes * 60_000
        const coolMap = recallCooled.get(sessionKey) ?? new Map()
        const idOfRow = (row) => {
          const direct = String(row?.id ?? '')
          if (direct) return direct
          const loc = String(row?.loc ?? '')
          return loc.includes('#') ? loc.slice(loc.lastIndexOf('#') + 1) : ''
        }
        const usable = cdMs > 0
          ? raw.filter((row) => at.getTime() - (Number(coolMap.get(idOfRow(row))) || 0) >= cdMs)
          : raw
        const entry = failed ? null : pickRecallEntry(usable)
        /* 2026-12-01：候选落到哪一步——raw 有没有、冷却筛掉几条、最后挑中谁。 */
        appendLog(
          config.logPath,
          logLine(
            at,
            'recall-cand',
            `raw=${raw.length} usable=${usable.length} entry=${entry?.id ?? '-'} failed=${failed || '-'}`,
          ),
        )
        if (failed) {
          // 抛错：只写日志，不抛、不影响本轮对话。
        } else if (!entry) {
          failed = raw.length === 0 ? 'empty' : usable.length === 0 ? 'all-cooling' : 'bad-rows'
          /* 2026-12-01：这一轮什么都没注入。记下来——命题层的语料就是这些哑火的回合。 */
          const miss = {
            at: at.toISOString(),
            session: sessionKey,
            turn: Number(payload?.turn) || 0,
            q: clip(query, 160),
            terms: (Array.isArray(queryTermsOf(query)) ? queryTermsOf(query) : String(queryTermsOf(query) || '').split(/[\s,，、]+/)).filter(Boolean).slice(0, 16),
            reason: failed,
          }
          recordRecallMiss(config.stateDir, miss)
          appendLog(
            config.logPath,
            logLine(at, 'recall-miss', `reason=${failed} q=${clip(query, 40)} terms=${miss.terms.join(',')}`),
          )
        } else {
          const text = renderRecall(entry)
          const tokens = estimateTokens(text)
          const cooldownMs = config.recallCooldownMinutes * 60_000
          const cooled = recallCooled.get(sessionKey) ?? new Map()
          const last = cooled.get(entry.id) ?? 0
          if (tokens > budget) {
            // 预算不够：静默放弃（不是故障，不写 recall-warn）。
          } else if (cooldownMs > 0 && at.getTime() - last < cooldownMs) {
            // 冷却中：同 session 同 id 不重复注入（同样静默）。
          } else {
            messages.push(createSoulMessage(text, SOUL_RECALL_KIND))
            injectedId = entry.id
            if (entry.id) assocSeeds.add(entry.id)
            cooled.set(entry.id, at.getTime())
            recallCooled.set(sessionKey, cooled)
            appendLog(config.logPath, logLine(at, 'recall', `ids=${entry.id} tokens=${tokens}`))
          }
        }
        const turnNo = Number(payload?.turn) || 0
        const querySha = sha256(query).slice(0, 16)
        putRecallCandidates({
          session: sessionKey,
          turn: turnNo,
          querySha,
          entries: raw.map((row) => ({ ...row, injected: row?.id === injectedId })),
        })
        if (raw.length > 0) {
          recordRecallEvents(config.memoryDbPath, {
            session: sessionKey,
            turn: turnNo,
            querySha,
            queryTerms: queryTermsOf(query),
            events: raw.map((row, index) => ({
              summary_id: row?.id,
              rank: index + 1,
              score: row?.score,
              channel: 'recall',
              injected: row?.id === injectedId,
            })),
          })
        }
        if (failed) {
          // 同一 session 同一原因只告警一次，别每 turn 刷一行；只写 id/原因，不记正文。
          const warnKey = `${sessionKey}\u0000${failed}`
          if (!recallWarned.has(warnKey)) {
            recallWarned.add(warnKey)
            const warning = `dsh-soul: 记忆召回失败，本轮跳过（${failed}）`
            appendLog(config.logPath, logLine(at, 'recall-warn', warning))
            logger?.warn?.(warning)
          }
        }
      }
    }
    /*
     * 2026-11-21 v0.4.2 条件触发（待办第 2 条）：看「上一次工具调用」，按 when_ctx 匹配记忆。
     * 时机限制：DSH 只有 pre-step、没有 pre-tool —— 这里注入的提示作用于**下一个**工具调用，
     * 不是拦住当前这一次。想更早，只能改宿主，不在本插件范围。
     * 硬约束：每轮最多 1 条；同 session 同 id 冷却 whenCooldownMinutes。
     * whenDryRun 默认 true：只写 when-dry 日志、不注入。先量命中率与误报，再接真发。
     */
    // 2026-11-21：不再跟 statePlan.emit 的门 --- 那个门只在每轮首个请求开，
    // 会让工具调用后的下一步永远检查不到。改成每步都查（库已优化成只扫签过 when 的几条）。
    if (config.whenInjection) {
      if (shadowPlan?.injectStable === true) whenCooled.delete(sessionKey)
      const call = pickLastToolCall(payload?.messages, events)
      if (!call?.tool) {
        // dry-run 诊断：认不出工具调用时也要留痕，否则「没命中」和「没生效」分不清。
        // 但同样降噪：首次照写，之后每 10 步一行 —— 每步一行会变成第二种刷屏。
        whenScanSteps += 1
        whenScanMisses += 1
        if (whenScanSteps === 1 || whenScanSteps % 10 === 0) {
          appendLog(config.logPath, logLine(at, 'when-scan', `no-tool-call steps=${whenScanSteps} miss=${whenScanMisses}`))
        }
      }
      if (call?.tool) {
        const ctx = { tool: call.tool, path: call.path || '', timeWindow: timeWindowOf(at) }
        let picked = null
        let failed = ''
        let scanned = 0
        try {
          const result = whenSearcher(config, ctx, 3)
          scanned = Number(result?.scanned ?? 0)
          const cooled = whenCooled.get(sessionKey) ?? new Map()
          const nowMs = at.getTime()
          const cooldownMs = config.whenCooldownMinutes * 60_000
          picked = (result.entries ?? []).find((entry) => {
            const last = cooled.get(entry.id)
            return cooldownMs <= 0 || !last || nowMs - last >= cooldownMs
          }) ?? null
          if (picked) {
            cooled.set(picked.id, nowMs)
            whenCooled.set(sessionKey, cooled)
            // 2026-11-21 第 3 条：dry-run 也记账、也冷却 —— 只记日志不冷却的话，同一条每步都命中，数据是假的。
            whenBump(picked)
          }
        } catch (error) {
          failed = error instanceof Error ? error.message : String(error)
        }
        whenScanSteps += 1
        if (!picked) whenScanMisses += 1
        // 未命中每 10 步留一行（命中、报错照常写）；steps/miss 给命中率留分母，否则日志降噪就把统计分母也删了。
        if (picked || failed || whenScanSteps % 10 === 0) {
          appendLog(config.logPath, logLine(at, 'when-scan', `tool=${call.tool} path=${call.path || '-'} scanned=${scanned} hit=${picked?.id ?? '-'} steps=${whenScanSteps} miss=${whenScanMisses}${failed ? ` err=${failed}` : ''}`))
        }
        if (picked) {
          if (picked.id) assocSeeds.add(picked.id)
          const text = clip(String(picked.title || picked.snippet || ''), 60)
          const tokens = estimateTokens(text)
          if (config.whenDryRun) {
            appendLog(config.logPath, logLine(at, 'when-dry', `tool=${call.tool} id=${picked.id} tokens=${tokens} text=${text}`))
          } else if (tokens <= config.whenBudgetTokens && whenLastTurn !== Number(payload?.turn ?? 0)) {
            whenLastTurn = Number(payload?.turn ?? 0)
            messages.push(createSoulMessage(text, SOUL_TRIGGER_KIND))
            appendLog(config.logPath, logLine(at, 'when', `tool=${call.tool} id=${picked.id} tokens=${tokens}`))
          }
        } else if (failed) {
          const warnKey = `${sessionKey}\u0000${failed}`
          if (!whenWarned.has(warnKey)) {
            whenWarned.add(warnKey)
            appendLog(config.logPath, logLine(at, 'when-warn', failed))
          }
        }
      }
    }
    /*
     * 2026-11-26 v0.12.2 第六路：L1 图 2 跳联想补召回（默认关）。
     * 种子 = 本轮已经注入的记忆（trigger / recall / when），沿 same-scene + same-source 边扩散。
     * assocDryRun 默认 true：只写 assoc-dry 日志，先量注入率（目标 10%–50%）与误报，再接真发。
     * 硬约束：每轮最多 1 条；同 session 同 id 冷却 assocCooldownMinutes。
     */
    if (config.assocInjection && assocSeeds.size > 0) {
      const turnNow = Number(payload?.turn ?? 0)
      if (assocLastTurn !== turnNow) {
        assocLastTurn = turnNow
        assocScanSteps += 1
        let entries = []
        let assocFailed = ''
        try {
          const result = await Promise.resolve(assocSearcher({ seeds: [...assocSeeds], limit: config.assocLimit, alpha: momentum.value }))
          entries = Array.isArray(result?.entries) ? result.entries : []
        } catch (error) {
          assocFailed = error instanceof Error ? error.message : String(error)
        }
        const cooled = assocCooled.get(sessionKey) ?? new Map()
        const nowMs = at.getTime()
        const cooldownMs = config.assocCooldownMinutes * 60_000
        const fresh = entries.filter((entry) => {
          if (!entry?.id || assocSeeds.has(entry.id)) return false
          const last = cooled.get(entry.id)
          return cooldownMs <= 0 || !last || nowMs - last >= cooldownMs
        })
        if (fresh.length === 0) {
          assocScanMisses += 1
          if (assocFailed && !assocWarned.has(assocFailed)) {
            assocWarned.add(assocFailed)
            appendLog(config.logPath, logLine(at, 'assoc-warn', assocFailed))
          }
          if (assocScanSteps === 1 || assocScanSteps % 10 === 0) {
            appendLog(config.logPath, logLine(at, 'assoc-scan', `hit=- steps=${assocScanSteps} miss=${assocScanMisses}${assocFailed ? ` err=${assocFailed}` : ''}`))
          }
        } else {
          const pickedText = fresh
            .map((entry) => String(entry.title || entry.snippet || ''))
            .filter(Boolean)
            .join('；')
          const text = clip(`联想：${pickedText}`, RECALL_TEXT_MAX_CHARS)
          const tokens = estimateTokens(text)
          if (tokens > config.assocBudgetTokens) {
            appendLog(config.logPath, logLine(at, 'assoc-warn', `budget-exceeded tokens=${tokens} budget=${config.assocBudgetTokens} ids=${fresh.map((entry) => entry.id).join(',')}`))
          } else if (config.assocDryRun) {
            appendLog(config.logPath, logLine(at, 'assoc-dry', `ids=${fresh.map((entry) => entry.id).join(',')} tokens=${tokens} steps=${assocScanSteps} miss=${assocScanMisses}`))
          } else {
            for (const entry of fresh) cooled.set(entry.id, nowMs)
            assocCooled.set(sessionKey, cooled)
            messages.push(createSoulMessage(text, SOUL_ASSOC_KIND))
            appendLog(config.logPath, logLine(at, 'assoc', `ids=${fresh.map((entry) => entry.id).join(',')} tokens=${tokens}`))
          }
        }
      }
    }
    // 三期 C1：每轮记下最近 2 条真人 user 消息，工具没传 query 时当「本轮在做什么」。
    rememberUserTexts(lastUserTexts(events, 2))
    const historyCounts = countSnapshots(events)
    const incomingSnapshots = messages.filter((message) => isSnapshotMessage(message))
    let pruned = { keep: [], dropped: [], counts: historyCounts }
    if (incomingSnapshots.length > 0) {
      pruned = planSnapshotPrune(
        historyCounts,
        incomingSnapshots.map((message) => snapshotMetaOf(message) ?? { kind: 'unknown', ids: [] }),
      )
      if (pruned.dropped.length > 0) {
        let cursor = 0
        messages = messages.filter((message) => {
          if (!isSnapshotMessage(message)) return true
          const keep = pruned.keep[cursor] !== false
          cursor += 1
          return keep
        })
      }
    }

    // 2026-11-24 第四刀：反思轮（默认关）。只在每 turn 第一步判断，按工具调用数触发。
    if (shouldInjectReflect({ events, everyTurns: config.reflectEvery, step: payload?.step })) {
      messages = [...messages, createSoulMessage(buildReflectPrompt({ projectList: projectName, everyTurns: config.reflectEvery }), 'soul-reflect')]
    }

    let plan = planBudget(measureInjections(messages), config.totalMaxTokens)
    if (config.enforceBudget && plan.cut.length > 0) {
      messages = applyBudgetPlan(messages, plan)
      plan = planBudget(measureInjections(messages), config.totalMaxTokens)
    }

    // 自己的魂引已经 push 过一次；若宿主的旧实现残留了同 kind 消息，只留最后一条。
    const seenSoul = messages.some((message) => message?.source?.kind === MESSAGE_KIND)
    const finalMessages = seenSoul
      ? messages.filter((message, index) => {
          if (message?.source?.kind !== MESSAGE_KIND) return true
          const lastSoul = messages.map((m) => m?.source?.kind).lastIndexOf(MESSAGE_KIND)
          return index === lastSoul
        })
      : [...messages]

    // 观测（一期 A 起，二期 B 改准）：fixed 才是固定注入，total 含整轮对话。
    // 预算裁剪、去重之后还留着的那条才算真发；后面的申报可能替换对象，按身份先记下。
    const stateDelivered = stateMessage != null && finalMessages.includes(stateMessage)
    const observed = measureRequestBudget(finalMessages)

    // R5 周检：主探针 7 天一轮，dream 收尾那轮跑快检；只读本地库、不出网、不额外起请求。
    const dreamTurn = isDreamTurn(events)
    const probe = maybeRunProbe(config, at, dreamTurn)
    if (probe.line) appendLog(config.logPath, logLine(at, 'probe', probe.line))

    // 三期 A5：dream 收尾那轮顺手跑一次 soul_tier preview（7 天一次，只记日志、不落库）。
    const tierLine = maybeLogTier(config, at, dreamTurn)
    if (tierLine) appendLog(config.logPath, logLine(at, 'tier', tierLine))

    // 预算申报（2026-10-28 改口径）：以前报的是 soul/partition/archive/time 四类合计，每轮红字
    // `3881/800` —— 800 那个目标早作废，四类合计也不是「固定注入」，纯噪音。现在只报真东西：
    // 常驻快照 tok + 记忆注入条数，阈值是可配的 `fixedMaxTokens`（默认 2500），超了才说一句。
    const notes = []
    if (observed.snapshot > config.fixedMaxTokens) {
      const resident = backend.countResident()
      const keptCount = countSnapshotEntries(finalMessages)
      notes.push(`【预算】snapshot:${observed.snapshot} · 记忆 ${resident > 0 ? `${keptCount}/${resident}` : `${keptCount}`}`)
    }
    if (probe.alert) {
      notes.push(
        `【预算】检索探针连续 ${Number(probe.state?.badStreak ?? 0)} 期不达标（最近 ${probe.state?.lastMainPassed ?? '?'}/${probe.state?.lastMainTotal ?? '?'}）`,
      )
    }
    if (notes.length > 0) {
      const idx = soulTargetIndex(finalMessages)
      if (idx >= 0) {
        const base = textOfMessage(finalMessages[idx])
        const kind = finalMessages[idx]?.source?.kind ?? MESSAGE_KIND
        finalMessages[idx] = createSoulMessage(`${base}${notes.map((note) => `\n${note}`).join('')}`, kind)
      }
    }

    // R3 护栏：常驻快照里出现 project/topic/fact/lesson 正文 = meow-memory 变胖了。
    // 只记日志 + 当轮申报，**不改它的源码**（交办单 §3 R3）。
    const drift = detectSnapshotDrift(finalMessages.filter((message) => isSnapshotMessage(message)))
    if (drift.length > 0) {
      const idx = soulTargetIndex(finalMessages)
      if (idx >= 0) {
        const base = textOfMessage(finalMessages[idx])
        const kind = finalMessages[idx]?.source?.kind ?? MESSAGE_KIND
        finalMessages[idx] = createSoulMessage(`${base}\n【预算】常驻快照出现 ${drift.join('/')} 正文（疑似变胖）`, kind)
      }
    }

    // 0.15.7：状态记账延后到最终消息确认之后；只合并当前会话，原子替换，坏文件不覆盖。
    if (statePlan.send && stateDelivered && stateReload.get(sessionKey) === stateReloadMark) {
      stateReload.delete(sessionKey)
    }
    if (!reloadStateCorrupt) {
      let latest = null
      try {
        latest = JSON.parse(readFileSync(reloadStateFile, 'utf8'))
      } catch {
        latest = existsSync(reloadStateFile) ? null : { version: 2, sessions: {} }
      }
      if (latest) {
        const latestSessions =
          latest && typeof latest.sessions === 'object' && latest.sessions !== null ? latest.sessions : {}
        const base =
          latestSessions[sessionKey] && typeof latestSessions[sessionKey] === 'object'
            ? latestSessions[sessionKey]
            : previousState
        latestSessions[sessionKey] = {
          ...base,
          lastInject: currentInject,
          at: at.toISOString(),
          lastReloadAt: reload ? at.toISOString() : base?.lastReloadAt ?? null,
          lastStateHash: stateDelivered ? stateHash : asText(base?.lastStateHash) || previousStateHash,
          lastStateTurn: statePlan.emit ? Number(payload?.turn) || base?.lastStateTurn : base?.lastStateTurn,
        }
        const recentStates = Object.fromEntries(
          Object.entries(latestSessions)
            .filter(([, value]) => value && typeof value === 'object')
            .sort((a, b) => String(b[1].at ?? '').localeCompare(String(a[1].at ?? '')))
            .slice(0, 12),
        )
        try {
          mkdirSync(config.stateDir, { recursive: true })
          const tmpFile = `${reloadStateFile}.${process.pid}.${randomUUID()}.tmp`
          try {
            writeFileSync(tmpFile, JSON.stringify({ version: 2, sessions: recentStates }, null, 2), {
              encoding: 'utf8',
              flag: 'wx',
            })
            renameSync(tmpFile, reloadStateFile)
          } catch (err) {
            try {
              unlinkSync(tmpFile)
            } catch {}
            throw err
          }
        } catch {
          // 状态写不了不影响注入
        }
      }
    }
    const prunedText = pruned.dropped.length > 0
      ? `pruned=${pruned.dropped.map((item) => `${item.kind}:${item.ids.length > 0 ? item.ids.join(',') : '-'}`).join('+')}/${pruned.dropped.length}`
      : 'pruned=none'

    appendLog(
      config.logPath,
      logLine(
        at,
        'inject',
        [
          `session=${asText(session?.id) || 'unknown'}`,
          `turn=${Number(payload?.turn ?? 0)}`,
          `step=${Number(payload?.step ?? 0)}`,
          `soul=${composed.tokens}tok/${composed.stage}`,
          `before=${plan.before}tok`,
          `after=${plan.after}tok`,
          `cut=${plan.cut.length > 0 ? plan.cut.join('+') : 'none'}`,
          `over=${plan.over}tok`,
          `observed=soul:${observed.soul} snapshot:${observed.snapshot} inject:${observed.inject} conv:${observed.conversation} fixed:${observed.fixed} total:${observed.total}tok`,
          prunedText,
          `hist=${historyCounts.initial}/${historyCounts.reinjection}/${historyCounts.hit}`,
          shadowLine,
        ].join(' '),
      ),
    )

    return { ...decision, messages: finalMessages }
  }

  handler.composeSoulAt = composeSoul
  /** 压缩结束后调用：本进程的「稳定段已发」记账作废，下一轮必须重发（2026-11-04）。 */
  handler.resetStable = (sessionKey) => {
    const key = asText(sessionKey) || 'unknown'
    stableSent.delete(key)
    stateReload.set(key, (stateReload.get(key) ?? 0) + 1)
  }
  return handler
}

