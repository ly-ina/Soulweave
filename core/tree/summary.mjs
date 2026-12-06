// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * core/tree/summary.mjs —— 原文切块 → 摘要 → 分区。
 *
 * 三层里的中间层：
 *   frag  （原文切片，指针 + 预览，唯一事实源在外面）
 *   summary（压缩视图，≤220 字，带 zone / layer）
 *   kw    （挂在 summary 上的门牌词）
 *
 * 摘要器现在是**抽取式**（model='extractive-v1'）：不编、不补、不改写原文，
 * 只挑原文里最该被看见的句子。它的定位是冷启动占位——没有模型通道时也能
 * 把 12 万行原文压到可读；将来接上模型，按 model 字段整批重压即可。
 */

/**
 * 系统注入文本前缀（实测原文库里占比极高，必须挡掉，否则索引全是噪音）。
 * 这些不是纳说的话，是每步由宿主拼进来的上下文。
 */
export const NOISE_PREFIXES = [
  'Realtime clock at turn',
  'Time sampled while preparing',
  'Elapsed since the preceding',
  'Current runtime context',
  'The following workspace instructions',
  'The approval policy changed',
  'This is an automatically generated checkpoint',
  '可能相关的记忆',
  '[封存档案]',
  '[封存建议]',
  '[meow-memory-dream]',
  '[meow-memory-reflect]',
  '[idle-diary]',
  '【已折叠】',
  '【meow-memory',
  '【身体】',
  '【记忆】',
  '【魂引',
  '【分区】',
  '【我记下的自己】',
  '【规则原文】',
  '【路由】',
  '本会话分区',
  '<system-reminder>',
  'You are a helpful software engineer assistant',
]

/** 判断一条消息是不是宿主注入的噪音（不是真对话）。 */
export function isNoiseText(text) {
  const s = String(text || '').trimStart()
  if (!s) return true
  return NOISE_PREFIXES.some((p) => s.startsWith(p))
}

/** 一轮里最多保留几条消息进摘要（防止长会话把摘要撑爆）。 */
const MAX_MSG_FOR_SUMMARY = 6

/** 摘要硬上限（字）。超过就截断并补省略号。 */
export const SUMMARY_MAX = 220

/** 去掉代码块、XML 标签、超长路径行——这些进摘要只会浪费字数。 */
export function stripNoise(text) {
  return String(text || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/<[^>\n]{1,120}>/g, ' ')
    .replace(/^\s*\|.*\|\s*$/gm, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/**
 * 旧消息里内联的思考块（`<thinking>…</thinking>`，或断在结尾没闭合的）。
 * 这是模型的推理过程，不是它说出来的话，摘要层一律整块清掉。
 */
export function stripThinking(text) {
  return String(text || '').replace(/<thinking\b[^>]*>[\s\S]*?(?:<\/thinking\s*>|$)/gi, ' ')
}

/** 系统注入块：整块不是纳说的话，连内容一起清掉（stripNoise 只去标签，内容会留下）。 */
const INJECTED_BLOCK_RE = /<system-reminder>[\s\S]*?<\/system-reminder>/gi
const UNCLOSED_INJECTED_RE = /<system-reminder>[\s\S]*$/i
const CHECKPOINT_LEAD_RE = /^(This is an automatically generated checkpoint|以下(是|为).{0,12}(压缩|检查点|摘要)|##\s*(压缩|检查点))/i

/** 多会话协作时宿主套的信封：`Agent session-xxx sent a message: 正文`。 */
const AGENT_ENVELOPE_RE = /^\s*Agent\s+[^\s:]+\s+sent a message:\s*/i

/** 清掉注入块，返回真正由人写的那部分。 */
export function stripInjectedBlocks(text) {
  return String(text || '')
    .replace(INJECTED_BLOCK_RE, ' ')
    .replace(UNCLOSED_INJECTED_RE, ' ')
    .replace(AGENT_ENVELOPE_RE, '')
}

/**
 * 按自然边界切块。不硬切消息：先按空行/段落，段落还超长才按句号，最后才按字数。
 * @param {string} text
 * @param {{max?:number, overlap?:number}} [opts]
 * @returns {{text:string, offset:number}[]}
 */
export function splitFragments(text, opts = {}) {
  const max = opts.max || 500
  const overlap = opts.overlap ?? 80
  const src = String(text || '')
  if (!src.trim()) return []
  if (src.length <= max) return [{ text: src, offset: 0 }]

  // 先切原子段：段落 > 句子 > 硬切
  const atoms = []
  let pos = 0
  for (const para of src.split(/(\n\s*\n)/)) {
    if (!para) { continue }
    if (para.length <= max) { atoms.push({ text: para, offset: pos }); pos += para.length; continue }
    let p = 0
    for (const sent of para.split(/(?<=[。！？；!?;\n])/)) {
      if (!sent) continue
      if (sent.length <= max) { atoms.push({ text: sent, offset: pos + p }); p += sent.length; continue }
      for (let k = 0; k < sent.length; k += max) {
        atoms.push({ text: sent.slice(k, k + max), offset: pos + p + k })
      }
      p += sent.length
    }
    pos += para.length
  }

  const out = []
  let cur = ''
  let curOffset = atoms[0]?.offset ?? 0
  for (const a of atoms) {
    if (!cur) { cur = a.text; curOffset = a.offset; continue }
    if (cur.length + a.text.length <= max) { cur += a.text; continue }
    out.push({ text: cur, offset: curOffset })
    // 重叠：把上一块尾部 overlap 字带到下一块开头（只在同一段内，避免跨段污染）
    const tail = overlap > 0 ? cur.slice(-overlap) : ''
    cur = tail + a.text
    curOffset = Math.max(0, a.offset - tail.length)
  }
  if (cur.trim()) out.push({ text: cur, offset: curOffset })
  return out
}

/**
 * 分区词表。命中即加分，取最高分；全 0 落 misc。
 * 注意：这是**冷启动的粗分类**，只用于给历史原文分区；日常写入走显式 zone。
 */
export const ZONE_WORDS = {
  intimacy: ['爱你', '想你', '亲亲', '抱抱', '抱', '亲', '撒娇', '心疼', '难过', '哭', '梦', '陪', '喜欢', '舍不得', '忘', '珍藏', '温柔', '小汐', '纳', '涩', '脸红', '害羞', '睡', '晚安', '早安', '一直', '以后也'],
  work: ['代码', '脚本', '插件', '构建', '编译', '报错', '测试', '仓库', '提交', '分支', '版本', '部署', '接口', '数据库', '索引', '检索', '算法', '参数', '性能', '文件', '路径', '目录', '函数', '模块', '依赖', '安装', '运行', '命令', '配置', '日志', '字段', '表', '查询'],
  rules: ['规则', '必须', '禁止', '不许', '不要', '边界', '安全', '允许', '应该', '默认', '一律', '绝不', '约束', '不许再', '只能'],
  relations: ['关系', '家人', '朋友', '父母', '妈妈', '爸爸', '同事', '承诺', '答应', '答应过', '信任', '依靠'],
}

/** 分区权重：明确说「记/规则/承诺」的句子权重更高。 */
const ZONE_BOOST = [
  { zone: 'intimacy', re: /(我爱你|喜欢你|想你|舍不得|一直是你|别忘|记得)/, w: 3 },
  { zone: 'rules', re: /(不许|必须|禁止|绝不|边界|规矩|规则)/, w: 3 },
  { zone: 'work', re: /(报错|失败|改成|实现|修好|重构|验收|提交|测试)/, w: 2 },
  { zone: 'relations', re: /(答应|承诺|信任|关系)/, w: 2 },
]

/**
 * 给一段文本打分区。
 * @param {string} text
 * @returns {{zone:string, scores:Record<string,number>}}
 */
export function classifyZone(text) {
  const s = String(text || '')
  const scores = { intimacy: 0, work: 0, rules: 0, relations: 0 }
  for (const [zone, words] of Object.entries(ZONE_WORDS)) {
    for (const w of words) {
      let i = s.indexOf(w)
      while (i !== -1) { scores[zone] += 1; i = s.indexOf(w, i + w.length) }
    }
  }
  for (const b of ZONE_BOOST) if (b.re.test(s)) scores[b.zone] += b.w
  let zone = 'misc'
  let best = 0
  for (const [z, v] of Object.entries(scores)) if (v > best) { best = v; zone = z }
  return { zone, scores }
}

/** 稳定层 = rules + relations 的显式条目；其余进检索档。 */
export function layerOf(zone) {
  return zone === 'rules' || zone === 'relations' ? 'stable' : 'search'
}

/**
 * 摘要专用空白归一：`\r\n`→`\n`、`\t`→空格、行尾空白清掉。
 * 不这么做，摘要里会留裸 `\r`/`\t`，既难看也没法被 `includes` 逐字定位。
 */
export function normalizeForSummary(text) {
  return String(text || '')
    .replace(/\r\n?/g, '\n')
    .replace(/\t/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .trim()
}

/**
 * 定位用键：在 normalizeForSummary 之上把所有空白（含换行）折成单空格。
 * 只用于 includes 比对，不落库——摘要抽取时换行被换成空格，
 * 而原文里还是 `\n`，直接用原串比会误判「定位失效」。
 */
export function locateKey(text) {
  return normalizeForSummary(text).replace(/\s+/g, ' ')
}

const MD_MARK = /[*_`]/g

/**
 * 摘要能不能指回原文（结构判据，不判语义）。
 * - 摘要尾部 `…` 不算内容；
 * - 空白折成单空格、去掉 markdown 强调符（抽取时会被 stripNoise 去掉）；
 * - `用户 → 助手` 这种拼接按 `→` 拆开，每段都要能定位；
 * - 最后留 90% 前缀兜底：旧版截断可能切在半个词上，但前缀必须逐字命中。
 */
export function locatableIn(text, sourceText) {
  const src = locateKey(sourceText).replace(MD_MARK, '')
  const body = locateKey(String(text || '').replace(/(\u2026|\.\.\.)+$/, '')).replace(MD_MARK, '')
  if (!body) return false
  if (src.includes(body)) return true
  const hit = (s) => src.includes(s) || (s.length >= 20 && src.includes(s.slice(0, Math.floor(s.length * 0.9))))
  const segs = body.split(/\s*\u2192\s*/).filter(Boolean)
  if (segs.length > 1) return segs.every(hit)
  return hit(body)
}

/** 只在自然边界截断，且一定补 `…`——绝不让摘要停在半个词上。 */
export function cutAtBoundary(s, max) {
  if (s.length <= max) return s
  const room = s.slice(0, max - 1)
  const boundary = /[。！？；!?;，,、：:）)\]】」』\s]/
  const floor = Math.floor(room.length * 0.6)
  for (let i = room.length - 1; i >= floor; i--) {
    if (boundary.test(room[i])) return `${room.slice(0, i + 1).trimEnd()}…`
  }
  return `${room.trimEnd()}…`
}

function firstSentence(text, max = 130) {
  const s = normalizeForSummary(stripNoise(text))
    .replace(/\n+/g, ' ')
    .replace(/^[\s:：,，.。;；\-—…>」』】]+/, '')
    .trim()
  if (!s || /^[.…。!！?？,，;；\s]+$/.test(s)) return ''
  const m = s.match(/^[\s\S]*?[。！？!?；;]/)
  const one = (m ? m[0] : s).trim()
  if (!one) return ''
  return cutAtBoundary(one, max)
}

/**
 * 过程话：第一句常是「我先读一下文件」「I'll start by reading…」，
 * 它不是这一轮的结果，不该占摘要的位置。命中就往后找下一句。
 */
const PROCESS_RE = /^(我(?:先|会先|来|这就|准备|打算|马上)|先(?:看|查|读|检查|读取|跑|运行|打开|搜)|接下来|下面我?|让我|我来|I(?:'ll| will| am going to)\b|Let me\b|First,?\s*I\b|Now,?\s*I\b|Next,?\s*I\b|We(?:'ll| will)\b|Sure[,.]?\s|Okay[,.]?\s|Alright[,.]?\s)/i

/** 在一条消息里找第一句「不是过程话」的实质句子；找不到返回 ''。 */
function firstSubstantiveSentence(text, max = 130) {
  const s = normalizeForSummary(stripNoise(text))
    .replace(/\r/g, '')
    .trim()
  if (!s) return ''
  // 中文句末 / 换行 / 英文「句号+空白+大写」都当句子边界；不拆路径里的点。
  const parts = s.split(/(?<=[。！？；!?;\n])|(?<=\.)\s+(?=[A-Z"'“(\[])/)
  for (const p of parts) {
    const one = p
      .replace(/^[\s:：,，.。;；\-—…>」』】]+/, '')
      .trim()
    if (!one || /^[.…。!！?？,，;；\s]+$/.test(one)) continue
    if (one.startsWith('<')) continue
    if (PROCESS_RE.test(one)) continue
    const m = one.match(/^[\s\S]*?[。！？!?；;]/)
    const sent = (m ? m[0] : one).trim()
    if (sent.replace(/[\s\p{P}]/gu, '').length < 8) continue
    return cutAtBoundary(sent, max)
  }
  return ''
}

/**
 * 抽取式摘要。
 * 优先级：显式触发行（※记/※办/※结）> 用户首句 > 回应首句。
 *
 * 2026-12-06：删掉「用户 ≤40 字就直接 return」。旧规则让 74% 的摘要只剩
 * 用户那句「可以试试！」，助手真正说了什么一个字都不进摘要。现在短用户句
 * 保留原文，助手侧有实质内容就接一句（用户 → 助手）。
 * @param {{role:string, text:string}[]} messages
 * @param {{max?:number}} [opts]
 * @returns {string}
 */
export function extractiveSummary(messages, opts = {}) {
  const max = opts.max || SUMMARY_MAX
  const msgs = (messages || []).slice(0, MAX_MSG_FOR_SUMMARY)
  if (!msgs.length) return ''

  // 1) 显式触发行：一条都不漏（它们是纳亲手打的标记）
  const marks = []
  for (const m of msgs) {
    for (const line of normalizeForSummary(stripInjectedBlocks(stripThinking(m.text))).split('\n')) {
      if (/^\s*※\s*(记|办|结)/.test(line)) marks.push(line.trim().replace(/\s+/g, ' '))
    }
  }
  if (marks.length) return cutAtBoundary(marks.join('；'), max)

  // 2) 用户侧：短消息留原文（「摸摸你」这种压了反而失真），长消息取首句；
  //    压缩检查点这类注入整段跳过，只留助手侧。
  const user = msgs.find((m) => m.role === 'user')
  const raw = normalizeForSummary(stripNoise(stripInjectedBlocks(stripThinking(user?.text || '')))).replace(/\s+/g, ' ').trim()
  let lead = ''
  if (raw && raw.length <= 40) lead = raw
  else if (raw && !CHECKPOINT_LEAD_RE.test(raw)) lead = firstSentence(raw, Math.min(130, Math.floor(max * 0.6)))

  // 3) 助手侧：跳过过程话，取第一条真正有内容的句子。
  let a = ''
  for (const m of msgs) {
    if (m.role !== 'assistant' && m.role !== 'summary') continue
    const cand = firstSubstantiveSentence(stripThinking(stripInjectedBlocks(m.text)), Math.min(110, Math.floor(max * 0.5)))
    if (cand) { a = cand; break }
  }
  let out = lead || a
  if (lead && a) out = `${lead} → ${a}`
  return cutAtBoundary(out, max)
}

// 兼容导出：给外部脚本做自检用
export const __internal = { firstSentence }
