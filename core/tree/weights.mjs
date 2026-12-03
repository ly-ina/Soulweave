// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * core/tree/weights.mjs —— kw_link 权重的唯一公式与重标定。
 *
 * 公式：weight = tf * log(1 + N / df)
 *   N  = 当前 summary 总数
 *   df = 该词被多少条 summary 引用（kw.df，必须与 kw_link 行数一致）
 *
 * 为什么需要重标定：
 *   旧实现只在写入那一刻按当时的 N / df 算一次权重，之后语料长大，
 *   同一条边永远停在旧刻度上。实测 50955 条边里 99.8% 与当前公式不符，
 *   早期写下的边被压到 0.86，新边却是 9.0——排序变成了「按写入年代」。
 *   这是矩阵的刻度问题，不是检索参数问题。
 */

/**
 * 单条边权重（保留 4 位小数，与落库精度一致）。
 *
 * 2026-11-30：tf 改成 BM25 饱和，不再线性乘。
 * 线性 tf 让「同一条摘要里出现 6 次」拿到 6 倍分，短摘要里一个词提两次
 * 就能压过真正对题但只提一次的那条（gold-blind-30 实测：R@5 不变，
 * MRR 0.164→0.240）。饱和后 tf 只负责「更强一点」，不负责「碾压」。
 *
 *   tf' = tf·(k1+1) / (tf+k1)，k1 = 1.2（BM25 常用默认）
 */
export const TF_SATURATION_K1 = 1.2

export function saturateTf(tf) {
  const f = Math.max(0, Number(tf) || 0)
  const k1 = TF_SATURATION_K1
  return (f * (k1 + 1)) / (f + k1)
}

export function kwWeight(tf, df, N) {
  const f = saturateTf(tf)
  const d = Math.max(1, Number(df) || 1)
  const n = Math.max(1, Number(N) || 1)
  return Number((f * Math.log(1 + n / d)).toFixed(4))
}

/**
 * 扫描全表，报告当前权重与公式的偏差。
 * @param {object} db
 * @returns {{total:number,N:number,stale:number,meanAbsDiff:number,maxAbsDiff:number}}
 */
export function kwWeightStats(db) {
  const N = Number(db.prepare('SELECT COUNT(*) n FROM summary').get()?.n) || 1
  const rows = db
    .prepare('SELECT l.tf, l.weight, k.df FROM kw_link l JOIN kw k ON k.id = l.kw_id')
    .all()
  let stale = 0
  let sum = 0
  let max = 0
  for (const r of rows) {
    const d = Math.abs(Number(r.weight) - kwWeight(r.tf, r.df, N))
    if (d > 0.001) {
      stale++
      sum += d
      if (d > max) max = d
    }
  }
  return {
    total: rows.length,
    N,
    stale,
    meanAbsDiff: stale ? Number((sum / stale).toFixed(4)) : 0,
    maxAbsDiff: Number(max.toFixed(4)),
  }
}

/**
 * 按当前 N / df 重算全部边权重。
 * @param {object} db
 * @param {{dryRun?:boolean}} [opts]
 */
export function recalibrateKwWeights(db, opts = {}) {
  const dryRun = opts.dryRun === true
  const N = Number(db.prepare('SELECT COUNT(*) n FROM summary').get()?.n) || 1
  const rows = db
    .prepare(
      'SELECT l.summary_id, l.kw_id, l.tf, l.weight, k.df FROM kw_link l JOIN kw k ON k.id = l.kw_id',
    )
    .all()
  const updates = []
  let sum = 0
  let max = 0
  for (const r of rows) {
    const want = kwWeight(r.tf, r.df, N)
    const d = Math.abs(Number(r.weight) - want)
    if (d > 0.0001) {
      updates.push([want, r.summary_id, r.kw_id])
      sum += d
      if (d > max) max = d
    }
  }
  const stats = {
    total: rows.length,
    N,
    changed: updates.length,
    meanAbsDiff: updates.length ? Number((sum / updates.length).toFixed(4)) : 0,
    maxAbsDiff: Number(max.toFixed(4)),
  }
  if (dryRun || updates.length === 0) return { ...stats, applied: false }

  const upd = db.prepare('UPDATE kw_link SET weight = ? WHERE summary_id = ? AND kw_id = ?')
  db.exec('BEGIN IMMEDIATE')
  try {
    for (const u of updates) upd.run(u[0], u[1], u[2])
    db.exec('COMMIT')
  } catch (e) {
    try { db.exec('ROLLBACK') } catch {}
    throw e
  }
  return { ...stats, applied: true }
}
