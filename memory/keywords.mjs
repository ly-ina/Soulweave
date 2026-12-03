// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * core/keywords.mjs —— 关键词归一化（零宿主依赖，可单独 node 跑）。
 *
 * 只做「同一个词的不同写法」这一层：
 *   NFKC（全角→半角）→ 去包裹标点 → 压空白 → 小写 → 常用繁转简
 *
 * 不做同义词合并。「同义词表」不手工维护：标准词从库里已有的
 * `memories.keywords` / `todos.keywords` 长出来，归一化后同键就复用旧写法，
 * 没有才新建（memory/route.mjs 负责查库）。
 *
 * 繁简表是字符级兜底，不是词典；表外繁体原样保留，遇到再补。
 */

/** 常用繁 → 简（单字，只收高频技术/日常用字）。 */
const TRAD_TO_SIMP = Object.freeze({
  這: '这', 個: '个', 們: '们', 來: '来', 時: '时', 間: '间', 會: '会', 說: '说',
  對: '对', 為: '为', 與: '与', 從: '从', 後: '后', 裡: '里', 裏: '里', 麼: '么',
  樣: '样', 過: '过', 還: '还', 開: '开', 關: '关', 發: '发', 現: '现', 實: '实',
  點: '点', 線: '线', 網: '网', 結: '结', 構: '构', 寫: '写', 讀: '读', 記: '记',
  憶: '忆', 詞: '词', 語: '语', 義: '义', 體: '体', 數: '数', 據: '据', 庫: '库',
  檔: '档', 標: '标', 準: '准', 確: '确', 認: '认', 誤: '误', 錯: '错', 測: '测',
  試: '试', 驗: '验', 環: '环', 節: '节', 轉: '转', 換: '换', 啟: '启', 動: '动',
  態: '态', 選: '选', 擇: '择', 傳: '传', 輸: '输', 內: '内', 總: '总', 統: '统',
  於: '于', 並: '并', 誰: '谁', 覺: '觉', 問: '问', 題: '题', 決: '决', 辦: '办',
  項: '项', 計: '计', 畫: '画', 圖: '图', 單: '单', 頁: '页', 軟: '软', 盤: '盘',
  鏈: '链', 連: '连', 組: '组', 變: '变', 類: '类', 陣: '阵', 條: '条', 遞: '递',
  歸: '归', 優: '优', 錄: '录', 誌: '志', 邏: '逻', 輯: '辑', 層: '层', 級: '级',
  雲: '云', 調: '调', 異: '异', 處: '处', 復: '复', 備: '备', 鏡: '镜',
  刪: '删', 壓: '压', 縮: '缩', 編: '编', 碼: '码', 捨: '舍', 棄: '弃', 舊: '旧',
  壞: '坏', 習: '习', 慣: '惯', 練: '练', 學: '学', 師: '师', 長: '长', 難: '难',
  簡: '简', 雜: '杂', 亂: '乱', 齊: '齐',
})

/** 关键词两端的包裹符：`「词」` / `(词)` / `【词】` 都当同一个词。 */
const WRAP_EDGE = /^[\s"'“”‘’「」『』【】()（）[\]<>《》]+|[\s"'“”‘’「」『』【】()（）[\]<>《》]+$/g

/**
 * 归一化一个关键词。
 * @param {unknown} raw
 * @returns {string} 归一化后的键；空输入返回 ''
 */
export function normalizeKeyword(raw) {
  let s = String(raw ?? '')
  try {
    s = s.normalize('NFKC')
  } catch {
    /* 老运行时没有 normalize 就按原样 */
  }
  s = s.replace(WRAP_EDGE, '')
  s = s.replace(/[\s\u3000]+/g, ' ')
  s = s.toLowerCase()
  s = Array.from(s, (ch) => TRAD_TO_SIMP[ch] ?? ch).join('')
  return s.trim()
}

/**
 * 把一段「A、B, C」拆成关键词数组。
 * 只按标点切，不按空格切——英文短语（`dsh soulweave`）要能作为一个词。
 * @param {unknown} text
 * @returns {string[]}
 */
export function splitKeywordList(text) {
  const raw = String(text ?? '')
  if (raw.trim() === '') return []
  const out = []
  const seen = new Set()
  for (const part of raw.split(/[,，、;；|｜/]+/)) {
    const key = normalizeKeyword(part)
    if (key === '' || seen.has(key)) continue
    seen.add(key)
    out.push(key)
  }
  return out
}

/** 尾部的「｜关键词：A、B」/「(关键词: A, B)」；匹配不到返回 null。 */
const KEYWORD_SUFFIX =
  /(?:[|｜]\s*(?:关键词|关键字|tags?|kw)\s*[:：]\s*([^|｜]+?)\s*$)|(?:[（(]\s*(?:关键词|关键字|tags?|kw)\s*[:：]\s*([^）)]+?)\s*[）)]\s*$)/i

/**
 * 从一条触发词正文里剥出关键词。
 * 语法（只认段尾，避免误伤正文）：
 *   ※记：内容 ｜ 关键词：甲、乙
 *   ※记：内容（关键词：甲, 乙）
 *
 * @param {string} body
 * @returns {{text:string, keywords:string[]}}
 */
export function extractKeywordSuffix(body) {
  const src = String(body ?? '')
  const m = KEYWORD_SUFFIX.exec(src)
  if (m === null) return { text: src.trim(), keywords: [] }
  const keywords = splitKeywordList(m[1] ?? m[2] ?? '')
  if (keywords.length === 0) return { text: src.trim(), keywords: [] }
  return { text: src.slice(0, m.index).trim(), keywords }
}

/**
 * 把新词对齐到库里已有的标准写法。
 * @param {string[]} incoming 已归一化的词
 * @param {Map<string,string>} known 归一化键 → 库里原写法
 * @returns {string[]} 标准写法（新词保留归一化形式）
 */
export function canonicalizeKeywords(incoming, known) {
  const out = []
  const seen = new Set()
  for (const key of Array.isArray(incoming) ? incoming : []) {
    const canonical = known instanceof Map && known.has(key) ? known.get(key) : key
    const dedupeKey = normalizeKeyword(canonical)
    if (dedupeKey === '' || seen.has(dedupeKey)) continue
    seen.add(dedupeKey)
    out.push(canonical)
  }
  return out
}
