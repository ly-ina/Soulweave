// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * core/tree/schema.mjs —— 树索引的四张表（frag / summary / kw / kw_link）。
 *
 * 落库位置：魂织自己的 `soul-memory.db`（同库不同表），不建独立库。
 * 原文全文仍在会话文件 / `soul.db` 里；frag 只存切块后的短文本与定位坐标，
 * 所以任何一层坏了都能从下一层重建。
 *
 * 幂等：全部 IF NOT EXISTS，老库直接跑不伤数据。
 */


export const TREE_SCHEMA_VERSION = 10

/** 读库里的 schema 版本；表不存在 / 没写过 / 不是数字都返回 null。 */
export function readTreeSchemaVersion(db) {
  try {
    const row = db.prepare("SELECT v FROM tree_meta WHERE k='schema_version'").get()
    const n = Number(row?.v)
    return Number.isFinite(n) ? n : null
  } catch {
    return null
  }
}

export function ensureTreeSchema(db) {
  const version = readTreeSchemaVersion(db)
  /**
   * 2026-12-05（1.0）：高版本库拒绝写入。
   * 旧版插件不认识新版 schema，ALTER 补列救不了语义变化，硬写只会把库写坏。
   * 明确抛错，让上层把「该升级插件」原样告诉人。
   */
  if (version !== null && version > TREE_SCHEMA_VERSION) {
    const err = new Error(
      `记忆库 schema 版本 ${version} 高于当前插件支持的 ${TREE_SCHEMA_VERSION}：请升级 Soulweave 后再用这个库（本次不会写入）。`
    )
    err.code = 'SOULWEAVE_SCHEMA_TOO_NEW'
    throw err
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS frag (
      id TEXT PRIMARY KEY,          -- sid:seq:idx
      sid TEXT NOT NULL,
      seq INTEGER NOT NULL,
      idx INTEGER NOT NULL,
      role TEXT,
      t INTEGER,
      len INTEGER NOT NULL DEFAULT 0,
      text TEXT NOT NULL,
      -- 写入侧来源标记：assistant_meta = 助手讨论判据/投影/过审的段落，
      -- 投影时整块跳过；NULL = 普通对话/用户/旧数据。
      source_kind TEXT
    );
    CREATE INDEX IF NOT EXISTS frag_sid ON frag(sid, seq, idx);
    CREATE INDEX IF NOT EXISTS frag_t ON frag(t);

    CREATE TABLE IF NOT EXISTS summary (
      id TEXT PRIMARY KEY,          -- sid:t<turn>
      sid TEXT NOT NULL,
      turn INTEGER NOT NULL,
      zone TEXT NOT NULL DEFAULT 'misc',
      layer TEXT NOT NULL DEFAULT 'search',
      text TEXT NOT NULL,
      model TEXT NOT NULL DEFAULT 'extractive-v1',
      src_len INTEGER NOT NULL DEFAULT 0,
      t INTEGER,
      created_at INTEGER NOT NULL,
      -- 摘要的主来源 frag；由抽取时确定，不回退到文本搜索。
      primary_frag_id TEXT,
      primary_method TEXT,
      primary_confidence REAL
    );
    CREATE INDEX IF NOT EXISTS summary_zone ON summary(zone, layer);
    CREATE INDEX IF NOT EXISTS summary_sid ON summary(sid, turn);

    -- 召回记账（2026-11-29）：每轮把候选池与被注入项落一行，供反馈闭环统计。
    -- 只记 id / 排名 / 分数 / 通道，不复制原文。
    CREATE TABLE IF NOT EXISTS recall_event (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      at INTEGER NOT NULL,
      session TEXT,
      turn INTEGER,
      step INTEGER,
      query_sha TEXT,
      query_terms TEXT,
      summary_id TEXT NOT NULL,
      rank INTEGER,
      score REAL,
      channel TEXT NOT NULL,
      injected INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS recall_event_summary ON recall_event(summary_id, at);
    CREATE INDEX IF NOT EXISTS recall_event_at ON recall_event(at);

    CREATE TABLE IF NOT EXISTS frag_summary (
      frag_id TEXT NOT NULL,
      summary_id TEXT NOT NULL,
      PRIMARY KEY (frag_id, summary_id)
    );
    CREATE INDEX IF NOT EXISTS frag_summary_s ON frag_summary(summary_id);

    CREATE TABLE IF NOT EXISTS kw (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      term TEXT NOT NULL,
      scene TEXT NOT NULL DEFAULT '',
      df INTEGER NOT NULL DEFAULT 0,
      UNIQUE(term, scene)
    );
    CREATE INDEX IF NOT EXISTS kw_term ON kw(term);

    CREATE TABLE IF NOT EXISTS kw_link (
      summary_id TEXT NOT NULL,
      kw_id INTEGER NOT NULL,
      tf INTEGER NOT NULL DEFAULT 1,
      weight REAL NOT NULL DEFAULT 0,
      PRIMARY KEY (summary_id, kw_id)
    );
    CREATE INDEX IF NOT EXISTS kw_link_kw ON kw_link(kw_id);
    -- 2026-12-02：检索排序只需要 id/sid/t，覆盖索引免掉几千次整行回表。
    CREATE INDEX IF NOT EXISTS summary_rank ON summary(id, sid, t);
    -- 2026-12-02：链接聚合按 kw_id 取 summary_id/weight，覆盖索引免回表。
    CREATE INDEX IF NOT EXISTS kw_link_cover ON kw_link(kw_id, summary_id, weight);

    -- 共现物化（2026-12-02）：把 expandTerms 的实时两跳 join 预先算成
    -- (词A kw.id, 词B kw.id, 加权共现 Σw1·w2, 共现摘要数)。
    -- a/b 直接用 kw.id，scene 天然带在 id 里，不另存列。
    -- 真源仍是 kw_link；本表只是可由 rebuildExpand 全量重建的缓存（实测 1.5s）。
    CREATE TABLE IF NOT EXISTS kw_expand (
      a INTEGER NOT NULL,
      b INTEGER NOT NULL,
      w REAL NOT NULL DEFAULT 0,
      n INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (a, b)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS kw_expand_a ON kw_expand(a, w DESC);
    -- 2026-12-03 性能修复：kw_expand_au / kw_expand_ad 触发器里有
    -- DELETE FROM kw_expand WHERE n <= 0，没索引时每次触发都全表扫 65 万行，
    -- 一轮 turn/end 实测 11.0 s。n<=0 的行几乎不存在，用 partial index 只索引它们，
    -- 删除退化成索引查找（同一轮降到 ~30 ms）。
    CREATE INDEX IF NOT EXISTS kw_expand_n ON kw_expand(n) WHERE n <= 0;

    -- 词级共现（2026-12-02）：kw_expand 的 a/b 是 kw.id，同一个词在不同 scene
    -- 有多行，查询时还要 join 回去按 term 聚合。这张表把「按 term 合并」也提前
    -- 算好：一行 = (词A, 词B, 加权共现和, 共现对次数)。
    -- 真源仍是 kw_link；由 kw_expand 的三个触发器跟着维护，可全量重建。
    CREATE TABLE IF NOT EXISTS kw_pair (
      a TEXT NOT NULL,
      b TEXT NOT NULL,
      w REAL NOT NULL DEFAULT 0,
      n INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (a, b)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS kw_pair_a ON kw_pair(a, w DESC);
    -- 同上：kw_pair_au / kw_pair_ad 里的 DELETE FROM kw_pair WHERE n <= 0
    -- 原来每次触发扫全表 63 万行。partial index 让它是 O(log n)。
    CREATE INDEX IF NOT EXISTS kw_pair_n ON kw_pair(n) WHERE n <= 0;

    CREATE TRIGGER IF NOT EXISTS kw_pair_ai AFTER INSERT ON kw_expand
    BEGIN
      INSERT INTO kw_pair(a, b, w, n)
      SELECT ka.term, kb.term, NEW.w, NEW.n
        FROM kw ka, kw kb
       WHERE ka.id = NEW.a AND kb.id = NEW.b
      ON CONFLICT(a, b) DO UPDATE SET w = kw_pair.w + excluded.w, n = kw_pair.n + excluded.n;
    END;

    CREATE TRIGGER IF NOT EXISTS kw_pair_au AFTER UPDATE OF w, n ON kw_expand
    BEGIN
      UPDATE kw_pair SET w = w + (NEW.w - OLD.w), n = n + (NEW.n - OLD.n)
       WHERE a = (SELECT term FROM kw WHERE id = NEW.a)
         AND b = (SELECT term FROM kw WHERE id = NEW.b);
      DELETE FROM kw_pair WHERE n <= 0;
    END;

    CREATE TRIGGER IF NOT EXISTS kw_pair_ad AFTER DELETE ON kw_expand
    BEGIN
      UPDATE kw_pair SET w = w - OLD.w, n = n - OLD.n
       WHERE a = (SELECT term FROM kw WHERE id = OLD.a)
         AND b = (SELECT term FROM kw WHERE id = OLD.b);
      DELETE FROM kw_pair WHERE n <= 0;
    END;

    -- 在线写入一致靠触发器：kw_link 增/删/改权重时只碰同一摘要内的词对。
    -- 注意：批量写入请走 rebuildExpand；INSERT OR REPLACE 若不带递归触发器
    -- 不会触发 DELETE 侧维护。
    CREATE TRIGGER IF NOT EXISTS kw_expand_ai AFTER INSERT ON kw_link
    BEGIN
      INSERT INTO kw_expand(a, b, w, n)
      SELECT NEW.kw_id, l.kw_id, NEW.weight * l.weight, 1
        FROM kw_link l WHERE l.summary_id = NEW.summary_id AND l.kw_id <> NEW.kw_id
      UNION ALL
      SELECT l.kw_id, NEW.kw_id, NEW.weight * l.weight, 1
        FROM kw_link l WHERE l.summary_id = NEW.summary_id AND l.kw_id <> NEW.kw_id AND true
      ON CONFLICT(a, b) DO UPDATE SET w = kw_expand.w + excluded.w, n = kw_expand.n + excluded.n;
    END;

    CREATE TRIGGER IF NOT EXISTS kw_expand_au AFTER UPDATE OF weight ON kw_link
    WHEN OLD.weight <> NEW.weight
    BEGIN
      UPDATE kw_expand SET w = w - OLD.weight * (SELECT weight FROM kw_link WHERE summary_id = OLD.summary_id AND kw_id = kw_expand.b), n = n - 1
        WHERE a = OLD.kw_id AND b IN (SELECT kw_id FROM kw_link WHERE summary_id = OLD.summary_id AND kw_id <> OLD.kw_id);
      UPDATE kw_expand SET w = w - OLD.weight * (SELECT weight FROM kw_link WHERE summary_id = OLD.summary_id AND kw_id = kw_expand.a), n = n - 1
        WHERE b = OLD.kw_id AND a IN (SELECT kw_id FROM kw_link WHERE summary_id = OLD.summary_id AND kw_id <> OLD.kw_id);
      DELETE FROM kw_expand WHERE n <= 0;
      INSERT INTO kw_expand(a, b, w, n)
      SELECT NEW.kw_id, l.kw_id, NEW.weight * l.weight, 1
        FROM kw_link l WHERE l.summary_id = NEW.summary_id AND l.kw_id <> NEW.kw_id
      UNION ALL
      SELECT l.kw_id, NEW.kw_id, NEW.weight * l.weight, 1
        FROM kw_link l WHERE l.summary_id = NEW.summary_id AND l.kw_id <> NEW.kw_id AND true
      ON CONFLICT(a, b) DO UPDATE SET w = kw_expand.w + excluded.w, n = kw_expand.n + excluded.n;
    END;

    -- 词级 df 汇总（2026-12-02）：expandTerms 下沉 SQL 时要跨 scene 取 SUM(df)，
    -- 每次 GROUP BY 22k 行太贵；这张小表由触发器跟着 kw.df 走。
    CREATE TABLE IF NOT EXISTS kw_df (
      term TEXT PRIMARY KEY,
      df INTEGER NOT NULL DEFAULT 0
    ) WITHOUT ROWID;

    CREATE TRIGGER IF NOT EXISTS kw_df_ai AFTER INSERT ON kw
    BEGIN
      INSERT INTO kw_df(term, df) VALUES (NEW.term, NEW.df)
      ON CONFLICT(term) DO UPDATE SET df = kw_df.df + excluded.df;
    END;

    CREATE TRIGGER IF NOT EXISTS kw_df_au AFTER UPDATE OF df ON kw
    WHEN OLD.df <> NEW.df
    BEGIN
      UPDATE kw_df SET df = df + (NEW.df - OLD.df) WHERE term = NEW.term;
    END;

    CREATE TRIGGER IF NOT EXISTS kw_df_ad AFTER DELETE ON kw
    BEGIN
      UPDATE kw_df SET df = df - OLD.df WHERE term = OLD.term;
      DELETE FROM kw_df WHERE df <= 0;
    END;

    CREATE TRIGGER IF NOT EXISTS kw_expand_ad AFTER DELETE ON kw_link
    BEGIN
      UPDATE kw_expand SET w = w - OLD.weight * (SELECT weight FROM kw_link WHERE summary_id = OLD.summary_id AND kw_id = kw_expand.b), n = n - 1
        WHERE a = OLD.kw_id AND b IN (SELECT kw_id FROM kw_link WHERE summary_id = OLD.summary_id);
      UPDATE kw_expand SET w = w - OLD.weight * (SELECT weight FROM kw_link WHERE summary_id = OLD.summary_id AND kw_id = kw_expand.a), n = n - 1
        WHERE b = OLD.kw_id AND a IN (SELECT kw_id FROM kw_link WHERE summary_id = OLD.summary_id);
      DELETE FROM kw_expand WHERE n <= 0;
    END;

    -- 语境中心：每个 (词, scene) 一行，centroid 是成员 summary 向量的均值。
    -- 向量只用来「判断一次」，判断结果沉在这里；检索端只读这张表，不再现算。
    -- 重建时按最近中心复用旧 scene 名，避免 k-means 标签漂移。
    CREATE TABLE IF NOT EXISTS kw_scene (
      term TEXT NOT NULL,
      scene TEXT NOT NULL,
      n INTEGER NOT NULL DEFAULT 0,
      dim INTEGER NOT NULL,
      centroid BLOB NOT NULL,
      model TEXT NOT NULL DEFAULT '',
      updated_at INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (term, scene)
    );
    CREATE INDEX IF NOT EXISTS kw_scene_term ON kw_scene(term);

    -- 词级向量：只用于离线判断「两个词是不是同一个意思」，检索端不读它。
    -- 2026-11-29 噪声词簇实验：合并的是冗余（同义），不是互补（共现）。
    CREATE TABLE IF NOT EXISTS kw_vec (
      term TEXT PRIMARY KEY,
      model TEXT NOT NULL,
      dim INTEGER NOT NULL,
      vec BLOB NOT NULL,
      updated_at INTEGER NOT NULL
    );

    -- 同义词簇：union-find 结果落盘，检索端只读这张表。
    CREATE TABLE IF NOT EXISTS term_cluster (
      term TEXT PRIMARY KEY,
      cluster_id INTEGER NOT NULL,
      size INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS term_cluster_c ON term_cluster(cluster_id);

    -- 句子级向量只挂在 summary 上（实测裸词向量没有区分度，不建词级向量）
    CREATE TABLE IF NOT EXISTS summary_vec (
      summary_id TEXT PRIMARY KEY,
      model TEXT NOT NULL,
      dim INTEGER NOT NULL,
      vec BLOB NOT NULL
    );

    -- 长条目分块向量（2026-12-06）：memprobe 一条常塞多件事，整条向量被稀释；
    -- 按句切块后单独编码，检索时同 summary 取最高块分。
    CREATE TABLE IF NOT EXISTS summary_chunk (
      chunk_id TEXT PRIMARY KEY,
      summary_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      text TEXT NOT NULL,
      model TEXT NOT NULL,
      dim INTEGER NOT NULL,
      vec BLOB NOT NULL
    );
    CREATE INDEX IF NOT EXISTS summary_chunk_s ON summary_chunk(summary_id);

    CREATE TABLE IF NOT EXISTS tree_meta (
      k TEXT PRIMARY KEY,
      v TEXT
    );

    -- SPEC-V2 §1：每次工具调用一行情景坐标（同库，和树索引一起搬/一起备份）
    CREATE TABLE IF NOT EXISTS scene (
      id TEXT PRIMARY KEY,          -- sid:seq
      sid TEXT NOT NULL,
      seq INTEGER NOT NULL DEFAULT 0,
      turn INTEGER NOT NULL DEFAULT 0,
      step INTEGER NOT NULL DEFAULT 0,
      tool TEXT,
      cwd TEXT NOT NULL DEFAULT '',
      path_pattern TEXT NOT NULL DEFAULT '',
      time_window TEXT NOT NULL DEFAULT '',
      intimacy REAL NOT NULL DEFAULT 0,
      tool_ms_window INTEGER NOT NULL DEFAULT 0,
      tool_count INTEGER NOT NULL DEFAULT 0,
      t INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS scene_sid ON scene(sid, seq);
    CREATE INDEX IF NOT EXISTS scene_tool ON scene(tool, path_pattern);
    CREATE INDEX IF NOT EXISTS scene_t ON scene(t);
  `)
  // 老库补列（SQLite 的 ADD COLUMN 只能一条条来）
  const fragCols = db.prepare('PRAGMA table_info(frag)').all().map((c) => c.name)
  if (!fragCols.includes('source_kind')) db.exec('ALTER TABLE frag ADD COLUMN source_kind TEXT')
  const summaryCols = db.prepare('PRAGMA table_info(summary)').all().map((c) => c.name)
  if (!summaryCols.includes('scene_id')) db.exec('ALTER TABLE summary ADD COLUMN scene_id TEXT')
  if (!summaryCols.includes('primary_frag_id')) db.exec('ALTER TABLE summary ADD COLUMN primary_frag_id TEXT')
  if (!summaryCols.includes('primary_method')) db.exec('ALTER TABLE summary ADD COLUMN primary_method TEXT')
  if (!summaryCols.includes('primary_confidence')) db.exec('ALTER TABLE summary ADD COLUMN primary_confidence REAL')
  if (version !== null && version < TREE_SCHEMA_VERSION) {
    db.prepare('INSERT INTO tree_meta(k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run('schema_migrated_from', String(version))
  }
  db.prepare('INSERT INTO tree_meta(k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run('schema_version', String(TREE_SCHEMA_VERSION))
}

/** 读树的规模，给工具和自检用。 */
export function treeStats(db) {
  const one = (sql) => {
    try { return db.prepare(sql).get()?.n ?? 0 } catch { return 0 }
  }
  return {
    frag: one('SELECT COUNT(*) n FROM frag'),
    summary: one('SELECT COUNT(*) n FROM summary'),
    kw: one('SELECT COUNT(*) n FROM kw'),
    link: one('SELECT COUNT(*) n FROM kw_link'),
    vec: one('SELECT COUNT(*) n FROM summary_vec'),
    scene: one('SELECT COUNT(*) n FROM scene'),
    teach: one('SELECT COUNT(*) n FROM gate_teach'),
  }
}
